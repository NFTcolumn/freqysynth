import './style.css';
import type { AnalysisResult, Note, QuantizeSettings, Grid, Scale } from './dsp/types';
import { quantize } from './dsp/notes';
import { hzToMidi, Yin } from './dsp/yin';
import { DEFAULT_PATCH, PRESETS, type Patch } from './audio/patch';
import { SynthGraph } from './audio/engine';
import { Recorder } from './audio/recorder';
import { Sequencer } from './audio/sequencer';
import { renderWav, encodeMidi, download } from './audio/export';
import { Scope } from './ui/scope';
import { PianoRoll, noteName } from './ui/pianoroll';
import { createKnob, createOptions, type KnobHandle } from './ui/knob';
import { Keyboard } from './ui/keyboard';
import { StepGrid } from './ui/stepgrid';
import {
  DrumMachine, defaultPatterns, emptyPattern, anyPatternHasSteps, patternHasSteps,
  DRUM_VOICES, MAX_STEPS, type DrumVoice, type Pattern,
} from './audio/drums';
import AnalyzeWorker from './dsp/analyze.worker?worker';

const STORAGE_KEY = 'freqysynth.session.v1';

/* ------------------------------------------------------------------ state */

interface Session {
  patch: Patch;
  quantizeSettings: QuantizeSettings;
  rawNotes: Note[];
  analysis: AnalysisResult | null;
  patterns: Pattern[];
  activePattern: number;
  song: number[];
  songMode: boolean;
  drumLevel: number;
}

const state: Session = {
  patch: { ...DEFAULT_PATCH },
  quantizeSettings: { grid: 'off', scale: 'off', root: 0, bpm: 120 },
  rawNotes: [],
  analysis: null,
  patterns: defaultPatterns(),
  activePattern: 0,
  song: [0, 0, 1, 0],
  songMode: false,
  drumLevel: 0.9,
};

let activePreset: string | null = null;

/* --------------------------------------------------------------- elements */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const statusEl = $('status');
const recordBtn = $<HTMLButtonElement>('record');
const recordTime = $('record-time');
const scopeMode = $('scope-mode');
const rdPitch = $('rd-pitch');
const rdNote = $('rd-note');
const rdLevel = $('rd-level');
const rdCount = $('rd-count');
const gate = $('gate');
const gateTitle = $('gate-title');
const gateBody = $('gate-body');

const scope = new Scope($<HTMLCanvasElement>('scope'));
const roll = new PianoRoll($<HTMLCanvasElement>('roll'));

/* ------------------------------------------------------------------ audio */

let ctx: AudioContext | null = null;
let graph: SynthGraph | null = null;
let sequencer: Sequencer | null = null;
let drums: DrumMachine | null = null;
const recorder = new Recorder();

/**
 * Safari starts every AudioContext suspended and only lets a user gesture resume it.
 * Constructing lazily on first interaction avoids a context that exists but is
 * permanently silent — the classic "works everywhere but Safari" audio bug.
 */
function ensureAudio(): { ctx: AudioContext; graph: SynthGraph; sequencer: Sequencer; drums: DrumMachine } {
  if (!ctx || !graph || !sequencer || !drums) {
    ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    graph = new SynthGraph(ctx, state.patch, ctx.destination);
    drums = new DrumMachine(ctx, graph.drumBus);
    drums.setLevel(state.drumLevel);
    sequencer = new Sequencer(graph, ctx, drums);
    sequencer.onStateChange = () => syncTransport();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return { ctx, graph, sequencer, drums };
}

function passInput() {
  return {
    notes: displayNotes(),
    contour: state.analysis?.contour ?? [],
    patch: state.patch,
    peak: state.analysis?.peak ?? 0,
    patterns: state.patterns,
    song: state.song,
    songMode: state.songMode,
    activePattern: state.activePattern,
    bpm: state.quantizeSettings.bpm,
  };
}

/** True when anything drum-related would actually make a sound. */
function drumsAudible(): boolean {
  return state.songMode
    ? state.song.length > 0 && anyPatternHasSteps(state.patterns)
    : patternHasSteps(state.patterns[state.activePattern]);
}

/* -------------------------------------------------------------- utilities */

function setStatus(text: string) {
  statusEl.textContent = text;
}

function displayNotes(): Note[] {
  return roll.getNotes();
}

function reQuantize() {
  const next = quantize(state.rawNotes, state.quantizeSettings);
  roll.setNotes(next, state.analysis?.duration ?? 1);
  rdCount.textContent = String(next.length);
}

function applyPatch() {
  graph?.applyPatch(state.patch);
  persist();
}

let persistTimer: number | null = null;
let restoredEdits: Note[] | null = null;

/**
 * Debounced: a knob drag fires onChange on every pointermove, and serializing the
 * whole analysis (a minute-long take is thousands of contour frames) on each one
 * stalls the drag badly. Nothing here needs to hit disk faster than a few times a
 * second.
 */
function persist() {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = window.setTimeout(persistNow, 400);
}

function persistNow() {
  persistTimer = null;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        patch: state.patch,
        quantizeSettings: state.quantizeSettings,
        rawNotes: state.rawNotes,
        // Piano-roll edits live only in the roll. Saving rawNotes alone meant every
        // repitch, resize and delete was silently discarded on the next refresh.
        editedNotes: roll.getNotes(),
        analysis: state.analysis,
        patterns: state.patterns,
        activePattern: state.activePattern,
        song: state.song,
        songMode: state.songMode,
        drumLevel: state.drumLevel,
      })
    );
  } catch {
    // Quota or private mode. Losing persistence is not worth interrupting the session.
  }
}

function restore() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return;
    const parsed = JSON.parse(saved) as Partial<Session> & {
      editedNotes?: Note[];
      /** Pre-song-mode shape: one 16-step pattern stored as bare lanes. */
      pattern?: Record<string, unknown>;
    };
    if (parsed.patch) state.patch = { ...DEFAULT_PATCH, ...parsed.patch };
    if (parsed.quantizeSettings) state.quantizeSettings = { ...state.quantizeSettings, ...parsed.quantizeSettings };
    if (parsed.rawNotes) state.rawNotes = parsed.rawNotes;
    if (parsed.analysis) state.analysis = parsed.analysis;
    if (parsed.editedNotes?.length) restoredEdits = parsed.editedNotes;
    if (typeof parsed.drumLevel === 'number') state.drumLevel = parsed.drumLevel;
    if (typeof parsed.activePattern === 'number') state.activePattern = parsed.activePattern;
    if (typeof parsed.songMode === 'boolean') state.songMode = parsed.songMode;
    if (Array.isArray(parsed.song)) state.song = parsed.song.filter((i) => typeof i === 'number');

    // Rebuilt lane-by-lane rather than assigned wholesale, so a session saved by an
    // older build — single pattern, 16 fixed steps, no length field — still loads.
    if (Array.isArray(parsed.patterns)) {
      state.patterns = state.patterns.map((fallback, index) => {
        const saved = parsed.patterns![index];
        if (!saved?.lanes) return fallback;
        const restored = emptyPattern(saved.length ?? 16);
        for (const voice of DRUM_VOICES) {
          const lane = saved.lanes[voice];
          if (!Array.isArray(lane)) continue;
          for (let i = 0; i < MAX_STEPS; i++) restored.lanes[voice][i] = !!lane[i];
        }
        return restored;
      });
    } else if (parsed.pattern) {
      const legacy = emptyPattern(16);
      for (const voice of DRUM_VOICES) {
        const lane = (parsed.pattern as Record<string, unknown>)[voice];
        if (!Array.isArray(lane)) continue;
        for (let i = 0; i < 16; i++) legacy.lanes[voice][i] = !!lane[i];
      }
      state.patterns[0] = legacy;
    }
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

/* ------------------------------------------------------------- recording */

let recordStart = 0;
let liveTimer: number | null = null;

async function toggleRecord() {
  const audio = ensureAudio();

  if (recorder.state === 'recording') {
    stopRecording();
    return;
  }

  recordBtn.dataset.busy = 'true';
  setStatus('REQUESTING MICROPHONE');
  const armed = await recorder.arm(audio.ctx);
  recordBtn.dataset.busy = 'false';

  if (!armed) {
    showGate(recorder.state);
    return;
  }

  audio.sequencer.stop();
  recorder.start();
  recordStart = performance.now();
  recordBtn.setAttribute('aria-pressed', 'true');
  scopeMode.textContent = 'WAVEFORM / LIVE';
  setStatus('RECORDING — HUM A MELODY');
  liveTimer = window.setInterval(tickLive, 1000 / 30);
}

function tickLive() {
  const frame = recorder.readScope();
  if (!frame) return;
  scope.drawWaveform(frame.waveform);

  const elapsed = (performance.now() - recordStart) / 1000;
  recordTime.textContent = elapsed.toFixed(1).padStart(4, '0');

  const db = 20 * Math.log10(Math.max(frame.level, 1e-5));
  rdLevel.textContent = `${db.toFixed(0)} DB`;

  const hz = estimateLivePitch(frame.waveform);
  if (hz > 0) {
    rdPitch.textContent = `${hz.toFixed(1)} HZ`;
    rdNote.textContent = noteName(hzToMidi(hz));
  } else if (hz === 0) {
    rdPitch.textContent = '—';
    rdNote.textContent = '—';
  }
}

/**
 * Live readout pitch.
 *
 * This was a zero-crossing count, which is wrong for exactly the signal it is fed: a
 * hum is harmonic-rich, every harmonic adds crossings, and the readout reported two
 * or three times the sung pitch. Runs the same YIN as the worker, throttled to ~8Hz —
 * one 2048-frame pass is ~2ms, so it is affordable at that rate and the number on
 * screen now matches the note that will actually be detected.
 */
let liveYin: Yin | null = null;
let lastPitchAt = 0;

function estimateLivePitch(frame: Float32Array): number {
  const now = performance.now();
  if (now - lastPitchAt < 120) return -1; // -1 = "no fresh reading", keep the last one
  lastPitchAt = now;

  const rate = ctx?.sampleRate ?? 44100;
  if (!liveYin) liveYin = new Yin(rate, frame.length, { threshold: 0.15 });

  let peak = 0;
  for (let i = 0; i < frame.length; i++) peak = Math.max(peak, Math.abs(frame[i]));
  if (peak < 0.01) return 0;

  const { frequency, aperiodicity } = liveYin.detect(frame);
  return aperiodicity <= 0.15 ? frequency : 0;
}

function stopRecording() {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  recordBtn.setAttribute('aria-pressed', 'false');
  const take = recorder.stop();

  if (!take || take.samples.length < 2048) {
    setStatus('TAKE TOO SHORT — HOLD RECORD LONGER');
    scopeMode.textContent = 'WAVEFORM';
    return;
  }

  setStatus('ANALYSING');
  scopeMode.textContent = 'PITCH CONTOUR';
  runAnalysis(take.samples, take.sampleRate);
}

let worker: Worker | null = null;

function runAnalysis(samples: Float32Array, sampleRate: number) {
  worker?.terminate();
  worker = new AnalyzeWorker();
  worker.onmessage = (event: MessageEvent<AnalysisResult>) => {
    const result = event.data;
    state.analysis = result;
    state.rawNotes = result.notes;
    reQuantize();
    scope.drawContour(result.contour, null, result.duration);

    if (result.notes.length === 0) {
      setStatus('NO PITCH FOUND — HUM LOUDER, CLOSER TO THE MIC');
    } else {
      setStatus(`${result.notes.length} NOTES / ${result.duration.toFixed(1)}S — PLAYING`);
      startPlayback();
    }
    persist();
    syncTransport();
  };
  // The buffer is transferred, not copied — a 60s take is ~10MB and structured-cloning
  // it stalls the main thread right when the UI needs to stay responsive.
  worker.postMessage({ samples, sampleRate }, [samples.buffer]);
}

/* ----------------------------------------------------------- drum grid */

let stepGrid: StepGrid | null = null;

function buildStepGrid() {
  stepGrid = new StepGrid(
    $('stepgrid'),
    { patterns: state.patterns, active: state.activePattern, song: state.song, songMode: state.songMode },
    {
      // Edits land on the next loop rather than rescheduling mid-pass, which would
      // restart the bar under the user's finger.
      onChange: () => {
        persist();
        syncTransport();
      },
      onAudition: (voice: DrumVoice) => {
        const audio = ensureAudio();
        audio.drums.trigger(voice, audio.ctx.currentTime + 0.01);
      },
      onSelectPattern: (index) => {
        state.activePattern = index;
        persist();
        syncTransport();
      },
      onSongModeChange: (on) => {
        state.songMode = on;
        persist();
        syncTransport();
        setStatus(on ? `SONG MODE — ${state.song.length} BARS` : 'PATTERN MODE');
        if (sequencer?.playing) startPlayback();
      },
    }
  );
}

/* ------------------------------------------------------------- keyboard */

let keyboard: Keyboard | null = null;
/** Live voices keyed by MIDI note, so key-up releases the exact voice key-down made. */
const heldVoices = new Map<number, { stop(time: number, release: number): void }>();

function buildKeyboard() {
  keyboard = new Keyboard($('keys'), {
    onNoteOn: (midi) => {
      const audio = ensureAudio();
      // Retrigger safety: a stuck voice on this pitch would never be released again.
      heldVoices.get(midi)?.stop(audio.ctx.currentTime, 0.02);
      const voice = audio.graph.noteOn(audio.ctx.currentTime, midi, 100);
      heldVoices.set(midi, voice);
    },
    onNoteOff: (midi) => {
      const voice = heldVoices.get(midi);
      if (!voice || !ctx) return;
      heldVoices.delete(midi);
      voice.stop(ctx.currentTime, state.patch.ampRelease);
    },
    onOctaveChange: (base) => setStatus(`KEYBOARD OCTAVE ${noteName(base)}`),
  });
}

/* ------------------------------------------------------------- playback */

function startPlayback() {
  const audio = ensureAudio();
  // Starting a pass runs allNotesOff, which silences any held keyboard voice. Panic
  // first so the key visuals and the heldVoices map do not outlive the sound.
  keyboard?.panic();
  heldVoices.clear();
  audio.sequencer.play(passInput());
  requestAnimationFrame(paintPlayhead);
}

function paintPlayhead() {
  if (!sequencer?.playing) {
    roll.setPlayhead(null);
    stepGrid?.setPlayPosition(null);
    if (state.analysis) scope.drawContour(state.analysis.contour, null, state.analysis.duration);
    return;
  }
  const position = sequencer.position();
  stepGrid?.setPlayPosition(sequencer.songPosition());
  if (state.analysis) {
    roll.setPlayhead(position);
    scope.drawContour(state.analysis.contour, position, state.analysis.duration);
  }
  requestAnimationFrame(paintPlayhead);
}

/* ------------------------------------------------------------- the gate */

function showGate(reason: string) {
  if (reason === 'unsupported') {
    gateTitle.textContent = 'NO MICROPHONE API';
    gateBody.textContent =
      'This browser does not expose getUserMedia. Mic capture also requires a secure origin — open the site over HTTPS or on localhost.';
  } else {
    gateTitle.textContent = 'MICROPHONE BLOCKED';
    gateBody.textContent =
      'The browser denied microphone access. Allow it for this site in your browser settings, then reload the page.';
  }
  gate.hidden = false;
  setStatus('MICROPHONE UNAVAILABLE');
}

$('gate-dismiss').addEventListener('click', () => {
  gate.hidden = true;
});

/* ---------------------------------------------------------- transport UI */

const transport = $('transport');
let playBtn: HTMLButtonElement;
let loopBtn: HTMLButtonElement;
let glideBtn: HTMLButtonElement;
let bpmValue: HTMLElement;
let octValue: HTMLElement;

function buildTransport() {
  playBtn = makeButton('PLAY', 'tbtn tbtn--wide', () => {
    const audio = ensureAudio();
    if (audio.sequencer.playing) audio.sequencer.stop();
    else startPlayback();
  });

  loopBtn = makeButton('LOOP', 'tbtn', () => {
    const audio = ensureAudio();
    audio.sequencer.loop = !audio.sequencer.loop;
    syncTransport();
    if (audio.sequencer.playing) startPlayback();
  });

  glideBtn = makeButton('MONO GLIDE', 'tbtn', () => {
    state.patch.glide = !state.patch.glide;
    applyPatch();
    syncTransport();
    if (sequencer?.playing) startPlayback();
  });

  const bpm = makeStepper('BPM', () => `${state.quantizeSettings.bpm}`, (delta) => {
    state.quantizeSettings.bpm = Math.max(40, Math.min(220, state.quantizeSettings.bpm + delta * 5));
    reQuantize();
    persist();
    syncTransport();
  });
  bpmValue = bpm.value;

  const octave = makeStepper('OCTAVE', () => (state.patch.octave > 0 ? `+${state.patch.octave}` : `${state.patch.octave}`), (delta) => {
    state.patch.octave = Math.max(-2, Math.min(2, state.patch.octave + delta));
    applyPatch();
    syncTransport();
    if (sequencer?.playing) startPlayback();
  });
  octValue = octave.value;

  const gridPicker = makeSegmented<Grid>('GRID', ['off', '1/16', '1/8', '1/4'], () => state.quantizeSettings.grid, (value) => {
    state.quantizeSettings.grid = value;
    reQuantize();
    persist();
  });

  const scalePicker = makeSegmented<Scale>('SCALE', ['off', 'chromatic', 'major', 'minor', 'pentatonic'], () => state.quantizeSettings.scale, (value) => {
    state.quantizeSettings.scale = value;
    reQuantize();
    persist();
  }, { off: 'OFF', chromatic: 'CHR', major: 'MAJ', minor: 'MIN', pentatonic: 'PENT' });

  const spacer = document.createElement('div');
  spacer.className = 'spacer';

  const wav = makeButton('EXPORT WAV', 'tbtn', async () => {
    // A drum pattern alone is worth exporting; requiring a recording made the button
    // silently do nothing when all you had was a beat.
    if (!state.analysis && !drumsAudible()) {
      setStatus('NOTHING TO EXPORT — RECORD OR MAKE A BEAT');
      return;
    }
    wav.disabled = true;
    setStatus('RENDERING WAV');
    try {
      const blob = await renderWav({ ...passInput(), drumLevel: state.drumLevel });
      download(blob, 'freqysynth.wav');
      setStatus('WAV EXPORTED');
    } catch {
      setStatus('WAV RENDER FAILED');
    } finally {
      wav.disabled = false;
    }
  });

  const mid = makeButton('EXPORT MIDI', 'tbtn', () => {
    if (displayNotes().length === 0) return;
    download(encodeMidi(displayNotes(), state.quantizeSettings.bpm, state.patch.octave), 'freqysynth.mid');
    setStatus('MIDI EXPORTED');
  });

  transport.append(playBtn, loopBtn, glideBtn, octave.el, bpm.el, gridPicker, scalePicker, spacer, wav, mid);
}

function makeButton(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}

function makeStepper(label: string, read: () => string, onStep: (delta: number) => void) {
  const el = document.createElement('div');
  el.className = 'stepper';

  const labelEl = document.createElement('div');
  labelEl.className = 'stepper__label';
  const small = document.createElement('small');
  small.textContent = label;
  const strong = document.createElement('strong');
  strong.textContent = read();
  labelEl.append(small, strong);

  const down = makeButton('−', '', () => onStep(-1));
  const up = makeButton('+', '', () => onStep(1));
  el.append(labelEl, down, up);

  return { el, value: strong };
}

function makeSegmented<T extends string>(
  label: string,
  options: readonly T[],
  read: () => T,
  onChange: (value: T) => void,
  labels?: Partial<Record<T, string>>
): HTMLElement {
  const el = document.createElement('div');
  el.className = 'segmented';
  const labelEl = document.createElement('span');
  labelEl.textContent = label;
  el.append(labelEl);

  const buttons: { value: T; button: HTMLButtonElement }[] = [];
  const paint = () => {
    for (const entry of buttons) entry.button.classList.toggle('is-on', entry.value === read());
  };

  for (const option of options) {
    const button = makeButton(labels?.[option] ?? option.toUpperCase(), '', () => {
      onChange(option);
      paint();
    });
    buttons.push({ value: option, button });
    el.append(button);
  }
  paint();
  return el;
}

let wasPlaying = false;

function syncTransport() {
  const playing = sequencer?.playing ?? false;

  // The status line otherwise stays on "PLAYING" after a pass ends, which reads as a
  // hung transport.
  if (wasPlaying && !playing) {
    setStatus(state.rawNotes.length ? `${displayNotes().length} NOTES / STOPPED` : 'STOPPED');
    keyboard?.panic();
    heldVoices.clear();
  }
  wasPlaying = playing;

  playBtn.textContent = playing ? 'STOP' : 'PLAY';
  playBtn.classList.toggle('is-on', playing);
  // A drum pattern is playable on its own — transport should not require a recording.
  playBtn.disabled = !state.analysis && !drumsAudible();

  loopBtn.classList.toggle('is-on', sequencer?.loop ?? false);
  loopBtn.setAttribute('aria-pressed', String(sequencer?.loop ?? false));

  glideBtn.classList.toggle('is-on', state.patch.glide);
  glideBtn.setAttribute('aria-pressed', String(state.patch.glide));

  bpmValue.textContent = `${state.quantizeSettings.bpm}`;
  octValue.textContent = state.patch.octave > 0 ? `+${state.patch.octave}` : `${state.patch.octave}`;
}

/* ------------------------------------------------------------- presets */

function buildPresets() {
  const host = $('presets');
  const buttons: { name: string; button: HTMLButtonElement }[] = [];

  const paint = () => {
    for (const entry of buttons) entry.button.classList.toggle('is-on', entry.name === activePreset);
  };

  for (const name of Object.keys(PRESETS)) {
    const button = makeButton(name, '', () => {
      Object.assign(state.patch, PRESETS[name]);
      activePreset = name;
      applyPatch();
      refreshControls(true);
      syncTransport();
      paint();
      setStatus(`PRESET ${name}`);
      if (sequencer?.playing) startPlayback();
    });
    buttons.push({ name, button });
    host.append(button);
  }
  paint();
}

/* --------------------------------------------------------------- racks */

const knobs: { key: keyof Patch; handle: KnobHandle }[] = [];
const optionSetters: (() => void)[] = [];

function buildRacks() {
  const host = $('racks');

  const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)}K` : `${Math.round(v)}`);
  const ms = (v: number) => (v >= 1 ? `${v.toFixed(2)}S` : `${Math.round(v * 1000)}MS`);
  const pct = (v: number) => `${Math.round(v * 100)}`;

  host.append(
    rack('OSC', [
      options('WAVE 1', ['sawtooth', 'square', 'triangle', 'sine', 'pulse'] as const, 'osc1Wave', {
        sawtooth: 'SAW', square: 'SQR', triangle: 'TRI', sine: 'SIN', pulse: 'PLS',
      }),
      options('WAVE 2', ['sawtooth', 'square', 'triangle', 'sine', 'pulse'] as const, 'osc2Wave', {
        sawtooth: 'SAW', square: 'SQR', triangle: 'TRI', sine: 'SIN', pulse: 'PLS',
      }),
      knob('osc2Detune', 'DETUNE', -50, 50, (v) => `${v.toFixed(0)}C`),
      knob('oscMix', 'MIX', 0, 1, pct),
      knob('subLevel', 'SUB', 0, 1, pct),
    ]),

    rack('FILTER', [
      options('TYPE', ['lowpass', 'highpass', 'bandpass'] as const, 'filterKind', {
        lowpass: 'LP', highpass: 'HP', bandpass: 'BP',
      }),
      knob('cutoff', 'CUTOFF', 30, 18000, (v) => `${hz(v)}HZ`, 'exp'),
      knob('resonance', 'RES', 0.1, 20, (v) => v.toFixed(1)),
      knob('filterEnvAmount', 'ENV AMT', 0, 1, pct),
      knob('keytrack', 'KEYTRK', 0, 1, pct),
    ]),

    rack('AMP ENV', [
      knob('ampAttack', 'ATTACK', 0.001, 3, ms, 'exp'),
      knob('ampDecay', 'DECAY', 0.001, 3, ms, 'exp'),
      knob('ampSustain', 'SUSTAIN', 0, 1, pct),
      knob('ampRelease', 'RELEASE', 0.005, 5, ms, 'exp'),
    ]),

    rack('FILTER ENV', [
      knob('filterAttack', 'ATTACK', 0.001, 3, ms, 'exp'),
      knob('filterDecay', 'DECAY', 0.001, 3, ms, 'exp'),
      knob('filterSustain', 'SUSTAIN', 0, 1, pct),
      knob('filterRelease', 'RELEASE', 0.005, 5, ms, 'exp'),
    ]),

    rack('LFO', [
      options('DEST', ['off', 'pitch', 'cutoff', 'amp'] as const, 'lfoDest', {
        off: 'OFF', pitch: 'PIT', cutoff: 'CUT', amp: 'AMP',
      }),
      knob('lfoRate', 'RATE', 0.05, 20, (v) => `${v.toFixed(2)}HZ`, 'exp'),
      knob('lfoDepth', 'DEPTH', 0, 1, pct),
    ]),

    rack('FX', [
      knob('drive', 'DRIVE', 0, 1, pct),
      knob('delayTime', 'DLY TIME', 0.02, 1.5, ms, 'exp'),
      knob('delayFeedback', 'DLY FBK', 0, 0.95, pct),
      knob('delayMix', 'DLY MIX', 0, 1, pct),
      knob('reverbSize', 'RVB SIZE', 0, 1, pct),
      knob('reverbMix', 'RVB MIX', 0, 1, pct),
    ]),

    rack('MASTER', [
      knob('width', 'WIDTH', 0, 2, (v) => v.toFixed(2)),
      knob('masterGain', 'GAIN', 0, 1, pct),
      knob('glideTime', 'GLIDE', 0.005, 1, ms, 'exp'),
      drumKnob(),
    ])
  );

  function rack(title: string, children: HTMLElement[]): HTMLElement {
    const el = document.createElement('section');
    el.className = 'rack';
    const heading = document.createElement('h2');
    heading.className = 'rack__title';
    heading.textContent = title;
    const body = document.createElement('div');
    body.className = 'rack__body';
    body.append(...children);
    el.append(heading, body);
    return el;
  }

  function knob(
    key: keyof Patch,
    label: string,
    min: number,
    max: number,
    format: (value: number) => string,
    curve: 'lin' | 'exp' = 'lin'
  ): HTMLElement {
    const handle = createKnob({
      label,
      min,
      max,
      curve,
      value: state.patch[key] as number,
      format,
      onChange: (value) => {
        (state.patch[key] as number) = value;
        activePreset = null;
        document.querySelectorAll('.presets button').forEach((b) => b.classList.remove('is-on'));
        applyPatch();
      },
    });
    knobs.push({ key, handle });
    return handle.el;
  }

  /** Drum level is not part of the synth patch, so it is wired separately. */
  function drumKnob(): HTMLElement {
    const handle = createKnob({
      label: 'DRUMS',
      min: 0,
      max: 1.5,
      value: state.drumLevel,
      format: (v) => `${Math.round(v * 100)}`,
      onChange: (value) => {
        state.drumLevel = value;
        drums?.setLevel(value);
        persist();
      },
    });
    return handle.el;
  }

  function options<K extends keyof Patch, T extends string>(
    label: string,
    values: readonly T[],
    key: K,
    labels?: Partial<Record<T, string>>
  ): HTMLElement {
    const handle = createOptions<T>({
      label,
      options: values,
      value: state.patch[key] as unknown as T,
      labels,
      onChange: (value) => {
        (state.patch[key] as unknown as T) = value;
        applyPatch();
      },
    });
    optionSetters.push(() => handle.set(state.patch[key] as unknown as T));
    return handle.el;
  }
}

/** Push patch state back into every control. `slam` animates, per the preset spec. */
function refreshControls(slam = false) {
  for (const entry of knobs) entry.handle.set(state.patch[entry.key] as number, slam);
  for (const setter of optionSetters) setter();
}

/* ----------------------------------------------------------------- boot */

function boot() {
  restore();
  buildTransport();
  buildStepGrid();
  buildKeyboard();
  buildPresets();
  buildRacks();
  refreshControls();
  syncTransport();

  recordBtn.addEventListener('click', () => void toggleRecord());

  roll.onEdit = (_notes, committed) => {
    rdCount.textContent = String(displayNotes().length);
    persist();
    // Reschedule only when the gesture ends. Doing it on every pointermove would
    // restart the pass on each pixel of a drag, which stutters instead of updating.
    if (committed && sequencer?.playing) startPlayback();
  };

  if (state.analysis) {
    reQuantize();
    // Restored edits win over the freshly re-derived quantization — they are the more
    // recent intent.
    if (restoredEdits) {
      roll.setNotes(restoredEdits, state.analysis.duration);
      rdCount.textContent = String(restoredEdits.length);
    }
    scope.drawContour(state.analysis.contour, null, state.analysis.duration);
    scopeMode.textContent = 'PITCH CONTOUR';
    setStatus(`RESTORED / ${state.rawNotes.length} NOTES`);
  } else {
    scope.blank();
    roll.draw();
  }
  syncTransport();

  // The debounce would otherwise drop the last edit if the tab closes inside its window.
  window.addEventListener('pagehide', persistNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistNow();
  });

  window.addEventListener('resize', () => {
    roll.draw();
    if (state.analysis) scope.drawContour(state.analysis.contour, null, state.analysis.duration);
  });

  window.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLElement && event.target.tagName === 'BUTTON' && event.key === ' ') return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (sequencer?.playing) sequencer.stop();
      else if (state.analysis) startPlayback();
    }
    if (event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey) void toggleRecord();
  });

}

boot();
