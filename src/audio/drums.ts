/**
 * Synthesised drum voices.
 *
 * No samples: an 808-lineage kit is cheap to synthesise, keeps the bundle tiny, and
 * — the actual reason — lets the same code render identically through an
 * OfflineAudioContext for WAV export. Sample loading would need fetches that the
 * offline render would have to wait on.
 */

export const DRUM_VOICES = ['KICK', 'SNARE', 'CLAP', 'HAT', 'OPEN', 'TOM'] as const;
export type DrumVoice = (typeof DRUM_VOICES)[number];

/** Lanes are always allocated at full size; `length` decides how much of them plays. */
export const MAX_STEPS = 64;
export const STEP_LENGTHS = [16, 32, 64] as const;
export const PATTERN_SLOTS = ['A', 'B', 'C', 'D'] as const;
export type PatternSlot = (typeof PATTERN_SLOTS)[number];

export interface Pattern {
  length: number;
  lanes: Record<DrumVoice, boolean[]>;
}

export function emptyPattern(length = 16): Pattern {
  return {
    length,
    lanes: DRUM_VOICES.reduce((acc, voice) => {
      // Full-size lanes mean shortening a pattern and lengthening it again does not
      // destroy the steps that were temporarily out of range.
      acc[voice] = new Array(MAX_STEPS).fill(false);
      return acc;
    }, {} as Record<DrumVoice, boolean[]>),
  };
}

export function patternHasSteps(pattern: Pattern): boolean {
  return DRUM_VOICES.some((voice) => pattern.lanes[voice].slice(0, pattern.length).some(Boolean));
}

export function anyPatternHasSteps(patterns: Pattern[]): boolean {
  return patterns.some(patternHasSteps);
}

/** A starter beat, so the grid is not a blank puzzle on first open. */
export function defaultPattern(): Pattern {
  const p = emptyPattern(16);
  [0, 4, 8, 12].forEach((i) => (p.lanes.KICK[i] = true));
  [4, 12].forEach((i) => (p.lanes.SNARE[i] = true));
  [0, 2, 4, 6, 8, 10, 12, 14].forEach((i) => (p.lanes.HAT[i] = true));
  return p;
}

export function defaultPatterns(): Pattern[] {
  return [defaultPattern(), emptyPattern(16), emptyPattern(16), emptyPattern(16)];
}

export class DrumMachine {
  private noise: AudioBuffer;
  readonly output: GainNode;

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.output = ctx.createGain();
    this.output.gain.value = 0.9;
    this.output.connect(destination);
    this.noise = this.buildNoise();
  }

  setLevel(value: number) {
    this.output.gain.setTargetAtTime(value, this.ctx.currentTime, 0.02);
  }

  private buildNoise(): AudioBuffer {
    const length = Math.floor(this.ctx.sampleRate * 0.5);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  private noiseSource(): AudioBufferSourceNode {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    return source;
  }

  private env(param: AudioParam, time: number, peak: number, decay: number, attack = 0.001) {
    param.cancelScheduledValues(time);
    param.setValueAtTime(0.0001, time);
    param.linearRampToValueAtTime(peak, time + attack);
    // Exponential, not linear: percussion decays exponentially and a linear tail
    // sounds like a synth pad with the volume pulled down.
    param.exponentialRampToValueAtTime(0.0001, time + decay);
  }

  trigger(voice: DrumVoice, time: number) {
    switch (voice) {
      case 'KICK': return this.kick(time);
      case 'SNARE': return this.snare(time);
      case 'CLAP': return this.clap(time);
      case 'HAT': return this.hat(time, 0.05);
      case 'OPEN': return this.hat(time, 0.32);
      case 'TOM': return this.tom(time);
    }
  }

  private kick(time: number) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.09);
    this.env(gain.gain, time, 1, 0.42);
    osc.connect(gain).connect(this.output);
    osc.start(time);
    osc.stop(time + 0.5);

    // Transient click — without it the kick reads as a soft sine thud on small speakers.
    const click = this.noiseSource();
    const clickFilter = this.ctx.createBiquadFilter();
    clickFilter.type = 'highpass';
    clickFilter.frequency.value = 1200;
    const clickGain = this.ctx.createGain();
    this.env(clickGain.gain, time, 0.28, 0.02);
    click.connect(clickFilter).connect(clickGain).connect(this.output);
    click.start(time);
    click.stop(time + 0.05);
  }

  private snare(time: number) {
    const noise = this.noiseSource();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1900;
    filter.Q.value = 0.7;
    const noiseGain = this.ctx.createGain();
    this.env(noiseGain.gain, time, 0.7, 0.19);
    noise.connect(filter).connect(noiseGain).connect(this.output);
    noise.start(time);
    noise.stop(time + 0.25);

    const body = this.ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(190, time);
    body.frequency.exponentialRampToValueAtTime(120, time + 0.1);
    const bodyGain = this.ctx.createGain();
    this.env(bodyGain.gain, time, 0.45, 0.12);
    body.connect(bodyGain).connect(this.output);
    body.start(time);
    body.stop(time + 0.2);
  }

  private clap(time: number) {
    // Three fast bursts plus a tail — a single burst reads as a snare, not a clap.
    const offsets = [0, 0.009, 0.018];
    for (const offset of offsets) {
      const noise = this.noiseSource();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1300;
      filter.Q.value = 1.2;
      const gain = this.ctx.createGain();
      this.env(gain.gain, time + offset, 0.5, 0.035);
      noise.connect(filter).connect(gain).connect(this.output);
      noise.start(time + offset);
      noise.stop(time + offset + 0.05);
    }
    const tail = this.noiseSource();
    const tailFilter = this.ctx.createBiquadFilter();
    tailFilter.type = 'bandpass';
    tailFilter.frequency.value = 1100;
    const tailGain = this.ctx.createGain();
    this.env(tailGain.gain, time + 0.026, 0.34, 0.16);
    tail.connect(tailFilter).connect(tailGain).connect(this.output);
    tail.start(time + 0.026);
    tail.stop(time + 0.25);
  }

  private hat(time: number, decay: number) {
    const noise = this.noiseSource();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 7200;
    const gain = this.ctx.createGain();
    this.env(gain.gain, time, 0.32, decay);
    noise.connect(filter).connect(gain).connect(this.output);
    noise.start(time);
    noise.stop(time + decay + 0.05);
  }

  private tom(time: number) {
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, time);
    osc.frequency.exponentialRampToValueAtTime(82, time + 0.22);
    const gain = this.ctx.createGain();
    this.env(gain.gain, time, 0.7, 0.34);
    osc.connect(gain).connect(this.output);
    osc.start(time);
    osc.stop(time + 0.4);
  }
}
