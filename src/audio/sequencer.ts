import type { ContourFrame, Note } from '../dsp/types';
import type { Patch } from './patch';
import { SynthGraph } from './engine';
import { buildGlideCurves } from './glide';
import { DRUM_VOICES, anyPatternHasSteps, patternHasSteps, type DrumMachine, type Pattern } from './drums';

export interface PassInput {
  notes: Note[];
  contour: ContourFrame[];
  patch: Patch;
  peak: number;
  patterns: Pattern[];
  /** Indices into `patterns`, played in order. Ignored unless `songMode`. */
  song: number[];
  songMode: boolean;
  /** Which pattern loops when `songMode` is off. */
  activePattern: number;
  bpm: number;
}

interface ChainEntry {
  patternIndex: number;
  /** Seconds from pass start. */
  offset: number;
  length: number;
}

/**
 * Schedules a whole pass on the audio clock and re-arms via timer for looping.
 *
 * A pass is one pattern in pattern mode, or the full chain in song mode, so a song
 * loops as a unit rather than each pattern looping independently.
 */
export class Sequencer {
  private timer: number | null = null;
  private startedAt = 0;
  private passLength = 0;
  private stepDuration = 0;
  private chain: ChainEntry[] = [];
  playing = false;
  loop = false;

  onStateChange: (() => void) | null = null;

  constructor(
    private readonly graph: SynthGraph,
    private readonly ctx: AudioContext,
    private readonly drums: DrumMachine
  ) {}

  /** Resolve which patterns play, in what order, at what offsets. */
  private buildChain(input: PassInput): ChainEntry[] {
    const step = 60 / input.bpm / 4;
    const order = input.songMode
      ? input.song.filter((i) => i >= 0 && i < input.patterns.length)
      : [input.activePattern];

    const entries: ChainEntry[] = [];
    let offset = 0;
    for (const patternIndex of order) {
      const length = input.patterns[patternIndex]?.length ?? 16;
      entries.push({ patternIndex, offset, length });
      offset += length * step;
    }
    return entries;
  }

  play(input: PassInput) {
    this.stop();

    const hasMelody = input.patch.glide ? input.contour.length > 0 : input.notes.length > 0;
    const hasDrums = input.songMode
      ? anyPatternHasSteps(input.patterns) && input.song.length > 0
      : patternHasSteps(input.patterns[input.activePattern] ?? { length: 0, lanes: {} as never });
    // Drums alone are a legitimate reason to hit play — you should be able to build a
    // beat before you have hummed anything.
    if (!hasMelody && !hasDrums) return;

    this.stepDuration = 60 / input.bpm / 4; // sixteenth notes
    this.chain = this.buildChain(input);
    const chainLength = this.chain.reduce((sum, e) => sum + e.length * this.stepDuration, 0);

    const melodyEnd = input.patch.glide
      ? (input.contour.length ? input.contour[input.contour.length - 1].time : 0)
      : input.notes.reduce((max, n) => Math.max(max, n.start + n.duration), 0);

    if (hasDrums && chainLength > 0) {
      // Round up to whole chain repeats so the beat and the melody stay locked instead
      // of drifting a little further apart on every loop.
      this.passLength = Math.max(chainLength, Math.ceil(Math.max(melodyEnd, 0.05) / chainLength) * chainLength);
    } else {
      this.passLength = Math.max(0.2, melodyEnd + 0.05);
    }

    const start = this.ctx.currentTime + 0.06; // small lead so the first hit is not late
    this.startedAt = start;
    this.playing = true;

    this.schedulePass(start, input, chainLength);
    this.arm(input, start, chainLength);
    this.onStateChange?.();
  }

  private schedulePass(at: number, input: PassInput, chainLength: number) {
    if (input.patch.glide) {
      const curves = buildGlideCurves(input.contour, input.patch.octave, input.peak);
      if (curves) this.graph.glideVoice(at, curves.pitch, curves.gate, curves.duration);
    } else {
      for (const note of input.notes) {
        const voice = this.graph.noteOn(at + note.start, note.midi, note.velocity);
        voice.stop(at + note.start + note.duration, input.patch.ampRelease);
      }
    }

    if (chainLength <= 0) return;
    const repeats = Math.max(1, Math.round(this.passLength / chainLength));

    for (let repeat = 0; repeat < repeats; repeat++) {
      const cycleStart = at + repeat * chainLength;
      for (const entry of this.chain) {
        const pattern = input.patterns[entry.patternIndex];
        if (!pattern) continue;
        const base = cycleStart + entry.offset;
        for (const voice of DRUM_VOICES) {
          const lane = pattern.lanes[voice];
          for (let step = 0; step < entry.length; step++) {
            if (lane[step]) this.drums.trigger(voice, base + step * this.stepDuration);
          }
        }
      }
    }
  }

  private arm(input: PassInput, passStart: number, chainLength: number) {
    const nextPass = passStart + this.passLength;
    // Wake a little before the pass boundary so the next pass is queued on the audio
    // clock ahead of time and the loop seam stays sample-accurate.
    const delay = Math.max(20, (nextPass - this.ctx.currentTime - 0.15) * 1000);

    this.timer = window.setTimeout(() => {
      if (!this.playing) return;
      if (this.loop) {
        this.startedAt = nextPass;
        this.schedulePass(nextPass, input, chainLength);
        this.arm(input, nextPass, chainLength);
      } else {
        this.playing = false;
        this.timer = null;
        this.onStateChange?.();
      }
    }, delay);
  }

  stop() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.playing) this.graph.allNotesOff(this.ctx.currentTime);
    this.playing = false;
    this.onStateChange?.();
  }

  /** Seconds into the current pass, for the melody playhead. */
  position(): number {
    if (!this.playing) return 0;
    const elapsed = this.ctx.currentTime - this.startedAt;
    if (elapsed < 0) return 0;
    return this.loop ? elapsed % this.passLength : Math.min(elapsed, this.passLength);
  }

  /** Which pattern is sounding and how far into it, for the step grid playhead. */
  songPosition(): { patternIndex: number; step: number; chainIndex: number } | null {
    if (!this.playing || this.stepDuration <= 0 || this.chain.length === 0) return null;

    const chainLength = this.chain.reduce((sum, e) => sum + e.length * this.stepDuration, 0);
    if (chainLength <= 0) return null;

    const within = this.position() % chainLength;
    for (let i = 0; i < this.chain.length; i++) {
      const entry = this.chain[i];
      const end = entry.offset + entry.length * this.stepDuration;
      if (within < end) {
        return {
          patternIndex: entry.patternIndex,
          chainIndex: i,
          step: Math.floor((within - entry.offset) / this.stepDuration),
        };
      }
    }
    return null;
  }
}
