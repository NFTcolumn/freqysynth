import type { Patch, Wave } from './patch';
import { midiToHz } from '../dsp/yin';

const MAX_VOICES = 16;

/**
 * OscillatorNode has no pulse wave, so build one from a harmonic series with a 25%
 * duty cycle. Cached per context — constructing a PeriodicWave per voice is wasteful
 * and shows up as allocation churn on dense sequences.
 */
function pulseWave(ctx: BaseAudioContext, cache: Map<string, PeriodicWave>): PeriodicWave {
  const existing = cache.get('pulse');
  if (existing) return existing;

  const harmonics = 32;
  const real = new Float32Array(harmonics);
  const imag = new Float32Array(harmonics);
  const duty = 0.25;
  for (let n = 1; n < harmonics; n++) {
    imag[n] = (2 / (n * Math.PI)) * Math.sin(Math.PI * n * duty);
  }
  const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  cache.set('pulse', wave);
  return wave;
}

function applyWave(osc: OscillatorNode, wave: Wave, ctx: BaseAudioContext, cache: Map<string, PeriodicWave>) {
  if (wave === 'pulse') osc.setPeriodicWave(pulseWave(ctx, cache));
  else osc.type = wave;
}

/** Asymmetric soft clip. tanh alone is too polite to read as "drive" on a hum. */
function driveCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = 1 + amount * 60;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return curve;
}

/** Exponentially decaying stereo noise burst — a serviceable room without an asset fetch. */
function buildImpulse(ctx: BaseAudioContext, size: number): AudioBuffer {
  const seconds = 0.25 + size * 3.5;
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const decay = 2 + size * 4;
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}

interface VoiceHandle {
  stop(time: number, release: number): void;
  kill(time: number): void;
  startedAt: number;
}

/**
 * The full signal path for one context. Instantiated twice: once live against an
 * AudioContext, once against an OfflineAudioContext for WAV export, so the exported
 * file is genuinely the same graph rather than a re-recording of the speaker output.
 */
export class SynthGraph {
  readonly ctx: BaseAudioContext;
  readonly input: GainNode;
  /**
   * Drums land here instead of `input`: they should hit the width stage and the
   * limiter, but routing them through the synth's drive, delay and reverb smears the
   * transients and turns the kit to mud.
   */
  readonly drumBus: GainNode;
  private readonly waveCache = new Map<string, PeriodicWave>();
  private readonly shaper: WaveShaperNode;
  private readonly delay: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly delayMix: GainNode;
  private readonly convolver: ConvolverNode;
  private readonly reverbMix: GainNode;
  private readonly dryGain: GainNode;
  private readonly master: GainNode;
  private readonly midGain: GainNode;
  private readonly sideGain: GainNode;
  private readonly lfo: OscillatorNode;
  private readonly lfoGain: GainNode;
  private voices: VoiceHandle[] = [];
  private patch: Patch;
  private lastReverbSize = -1;

  constructor(ctx: BaseAudioContext, patch: Patch, destination: AudioNode) {
    this.ctx = ctx;
    this.patch = patch;

    this.input = ctx.createGain();
    this.input.gain.value = 1;

    this.shaper = ctx.createWaveShaper();
    this.shaper.curve = driveCurve(patch.drive);
    this.shaper.oversample = '2x';

    // --- delay send (ping-pong-ish via a single line fed into both FX buses) ---
    this.delay = ctx.createDelay(2);
    this.delayFeedback = ctx.createGain();
    this.delayMix = ctx.createGain();
    this.delay.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delay);
    this.delay.connect(this.delayMix);

    // --- reverb send ---
    this.convolver = ctx.createConvolver();
    this.reverbMix = ctx.createGain();
    this.convolver.connect(this.reverbMix);

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 1;

    this.input.connect(this.shaper);
    this.shaper.connect(this.dryGain);
    this.shaper.connect(this.delay);
    this.shaper.connect(this.convolver);

    // --- mid/side width ---
    const preWidth = ctx.createGain();
    this.dryGain.connect(preWidth);
    this.delayMix.connect(preWidth);
    this.reverbMix.connect(preWidth);

    this.drumBus = ctx.createGain();
    this.drumBus.connect(preWidth);

    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    preWidth.connect(splitter);

    this.midGain = ctx.createGain();
    this.sideGain = ctx.createGain();
    const invert = ctx.createGain();
    invert.gain.value = -1;

    // mid = (L+R)/2 : both channels summed into one gain.
    splitter.connect(this.midGain, 0);
    splitter.connect(this.midGain, 1);
    // side = (L-R)/2 : right inverted before summing.
    splitter.connect(this.sideGain, 0);
    splitter.connect(invert, 1);
    invert.connect(this.sideGain);

    const sideInvert = ctx.createGain();
    sideInvert.gain.value = -1;
    this.sideGain.connect(sideInvert);

    this.midGain.connect(merger, 0, 0);
    this.sideGain.connect(merger, 0, 0);
    this.midGain.connect(merger, 0, 1);
    sideInvert.connect(merger, 0, 1);

    // Limiter — a hum stacked with resonance and drive clips trivially otherwise.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;

    this.master = ctx.createGain();
    merger.connect(limiter);
    limiter.connect(this.master);
    this.master.connect(destination);

    // Global LFO, fanned out to each voice as it is created.
    this.lfo = ctx.createOscillator();
    this.lfo.type = 'sine';
    this.lfoGain = ctx.createGain();
    this.lfo.connect(this.lfoGain);
    this.lfo.start();

    this.applyPatch(patch);
  }

  applyPatch(patch: Patch) {
    this.patch = patch;
    const t = this.ctx.currentTime;

    this.shaper.curve = driveCurve(patch.drive);

    this.delay.delayTime.setTargetAtTime(Math.min(2, patch.delayTime), t, 0.02);
    this.delayFeedback.gain.setTargetAtTime(Math.min(0.95, patch.delayFeedback), t, 0.02);
    this.delayMix.gain.setTargetAtTime(patch.delayMix, t, 0.02);
    this.reverbMix.gain.setTargetAtTime(patch.reverbMix, t, 0.02);
    this.dryGain.gain.setTargetAtTime(1 - patch.reverbMix * 0.4, t, 0.02);

    if (patch.reverbSize !== this.lastReverbSize) {
      this.convolver.buffer = buildImpulse(this.ctx, patch.reverbSize);
      this.lastReverbSize = patch.reverbSize;
    }

    this.midGain.gain.value = 0.5;
    this.sideGain.gain.value = 0.5 * patch.width;

    this.master.gain.setTargetAtTime(patch.masterGain, t, 0.02);

    this.lfo.frequency.setTargetAtTime(patch.lfoRate, t, 0.02);
    this.lfoGain.gain.setTargetAtTime(this.lfoAmount(patch), t, 0.02);
  }

  private lfoAmount(patch: Patch): number {
    if (patch.lfoDest === 'off') return 0;
    if (patch.lfoDest === 'pitch') return patch.lfoDepth * 100; // cents of detune
    if (patch.lfoDest === 'cutoff') return patch.lfoDepth * patch.cutoff * 0.9; // Hz
    // Amp modulation sums into the VCA gain, which the amp envelope peaks at ~0.28.
    // Anything larger drives the gain negative on the LFO's downswing, which inverts
    // phase and reads as distortion rather than tremolo.
    return patch.lfoDepth * 0.12;
  }

  /** Discrete note. Returns a handle so the sequencer can release or steal it. */
  noteOn(time: number, midi: number, velocity: number): VoiceHandle {
    const patch = this.patch;
    const ctx = this.ctx;
    const shifted = midi + patch.octave * 12;
    const freq = midiToHz(shifted);

    if (this.voices.length >= MAX_VOICES) {
      const oldest = this.voices.shift();
      oldest?.kill(time);
    }

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const sub = ctx.createOscillator();
    applyWave(osc1, patch.osc1Wave, ctx, this.waveCache);
    applyWave(osc2, patch.osc2Wave, ctx, this.waveCache);
    sub.type = 'sine';

    osc1.frequency.value = freq;
    osc2.frequency.value = freq;
    osc2.detune.value = patch.osc2Detune;
    sub.frequency.value = freq / 2;

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const gsub = ctx.createGain();
    g1.gain.value = 1 - patch.oscMix;
    g2.gain.value = patch.oscMix;
    gsub.gain.value = patch.subLevel;

    const filter = ctx.createBiquadFilter();
    filter.type = patch.filterKind;
    filter.Q.value = patch.resonance;

    const vca = ctx.createGain();
    vca.gain.value = 0;

    osc1.connect(g1).connect(filter);
    osc2.connect(g2).connect(filter);
    sub.connect(gsub).connect(filter);
    filter.connect(vca).connect(this.input);

    // LFO routing per voice.
    if (patch.lfoDest === 'pitch') {
      this.lfoGain.connect(osc1.detune);
      this.lfoGain.connect(osc2.detune);
    } else if (patch.lfoDest === 'cutoff') {
      this.lfoGain.connect(filter.frequency);
    } else if (patch.lfoDest === 'amp') {
      this.lfoGain.connect(vca.gain);
    }

    const level = (velocity / 127) * 0.28;
    this.scheduleAmpEnvelope(vca.gain, time, level, patch);
    this.scheduleFilterEnvelope(filter.frequency, time, shifted, patch);

    osc1.start(time);
    osc2.start(time);
    sub.start(time);

    let stopped = false;
    const handle: VoiceHandle = {
      startedAt: time,
      stop: (stopTime, release) => {
        if (stopped) return;
        stopped = true;
        const end = stopTime + release;
        vca.gain.cancelScheduledValues(stopTime);
        vca.gain.setValueAtTime(Math.max(vca.gain.value, 0.0001), stopTime);
        vca.gain.exponentialRampToValueAtTime(0.0001, end);
        filter.frequency.cancelScheduledValues(stopTime);
        osc1.stop(end + 0.02);
        osc2.stop(end + 0.02);
        sub.stop(end + 0.02);
      },
      kill: (killTime) => {
        if (stopped) return;
        stopped = true;
        // Ramp rather than hard-stop: an abrupt stop() on a running oscillator clicks.
        const end = killTime + 0.012;
        vca.gain.cancelScheduledValues(killTime);
        vca.gain.setValueAtTime(Math.max(vca.gain.value, 0.0001), killTime);
        vca.gain.exponentialRampToValueAtTime(0.0001, end);
        osc1.stop(end);
        osc2.stop(end);
        sub.stop(end);
      },
    };

    const cleanup = () => {
      this.voices = this.voices.filter((v) => v !== handle);
    };
    osc1.onended = cleanup;

    this.voices.push(handle);
    return handle;
  }

  /**
   * MONO GLIDE — drive a single voice from the raw continuous pitch contour instead
   * of quantized notes. This is what keeps the scoops and vibrato of the original
   * hum, which is the whole reason to record a voice rather than draw a melody.
   */
  glideVoice(startTime: number, pitchCurve: Float32Array, gateCurve: Float32Array, duration: number) {
    const patch = this.patch;
    const ctx = this.ctx;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const sub = ctx.createOscillator();
    applyWave(osc1, patch.osc1Wave, ctx, this.waveCache);
    applyWave(osc2, patch.osc2Wave, ctx, this.waveCache);
    sub.type = 'sine';
    osc2.detune.value = patch.osc2Detune;

    const subCurve = new Float32Array(pitchCurve.length);
    for (let i = 0; i < pitchCurve.length; i++) subCurve[i] = pitchCurve[i] / 2;

    osc1.frequency.setValueCurveAtTime(pitchCurve, startTime, duration);
    osc2.frequency.setValueCurveAtTime(pitchCurve, startTime, duration);
    sub.frequency.setValueCurveAtTime(subCurve, startTime, duration);

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const gsub = ctx.createGain();
    g1.gain.value = 1 - patch.oscMix;
    g2.gain.value = patch.oscMix;
    gsub.gain.value = patch.subLevel;

    const filter = ctx.createBiquadFilter();
    filter.type = patch.filterKind;
    filter.Q.value = patch.resonance;
    filter.frequency.value = patch.cutoff;

    const vca = ctx.createGain();
    vca.gain.value = 0;
    vca.gain.setValueCurveAtTime(gateCurve, startTime, duration);

    osc1.connect(g1).connect(filter);
    osc2.connect(g2).connect(filter);
    sub.connect(gsub).connect(filter);
    filter.connect(vca).connect(this.input);

    if (patch.lfoDest === 'pitch') {
      this.lfoGain.connect(osc1.detune);
      this.lfoGain.connect(osc2.detune);
    } else if (patch.lfoDest === 'cutoff') {
      this.lfoGain.connect(filter.frequency);
    }

    const end = startTime + duration + 0.05;
    osc1.start(startTime); osc2.start(startTime); sub.start(startTime);
    osc1.stop(end); osc2.stop(end); sub.stop(end);

    const handle: VoiceHandle = {
      startedAt: startTime,
      stop: () => {},
      kill: (killTime) => {
        vca.gain.cancelScheduledValues(killTime);
        vca.gain.setValueAtTime(Math.max(vca.gain.value, 0.0001), killTime);
        vca.gain.exponentialRampToValueAtTime(0.0001, killTime + 0.012);
        osc1.stop(killTime + 0.02); osc2.stop(killTime + 0.02); sub.stop(killTime + 0.02);
      },
    };
    this.voices.push(handle);
    osc1.onended = () => { this.voices = this.voices.filter((v) => v !== handle); };
    return handle;
  }

  private scheduleAmpEnvelope(param: AudioParam, time: number, peak: number, patch: Patch) {
    const attackEnd = time + Math.max(0.001, patch.ampAttack);
    const decayEnd = attackEnd + Math.max(0.001, patch.ampDecay);
    param.cancelScheduledValues(time);
    param.setValueAtTime(0.0001, time);
    param.linearRampToValueAtTime(peak, attackEnd);
    param.linearRampToValueAtTime(Math.max(0.0001, peak * patch.ampSustain), decayEnd);
  }

  private scheduleFilterEnvelope(param: AudioParam, time: number, midi: number, patch: Patch) {
    const nyquist = this.ctx.sampleRate / 2;
    const tracked = patch.cutoff * Math.pow(2, ((midi - 60) / 12) * patch.keytrack);
    const base = Math.min(nyquist * 0.95, Math.max(30, tracked));
    const peak = Math.min(nyquist * 0.95, base * Math.pow(2, patch.filterEnvAmount * 5));
    const sustain = Math.min(nyquist * 0.95, base + (peak - base) * patch.filterSustain);

    const attackEnd = time + Math.max(0.001, patch.filterAttack);
    const decayEnd = attackEnd + Math.max(0.001, patch.filterDecay);
    param.cancelScheduledValues(time);
    param.setValueAtTime(base, time);
    param.linearRampToValueAtTime(peak, attackEnd);
    param.linearRampToValueAtTime(sustain, decayEnd);
  }

  allNotesOff(time: number) {
    for (const voice of [...this.voices]) voice.kill(time);
    this.voices = [];
  }
}
