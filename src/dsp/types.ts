export interface Note {
  id: string;
  /** Seconds from start of recording. */
  start: number;
  /** Seconds. */
  duration: number;
  /** Fractional MIDI note number (kept fractional so un-quantizing stays lossless). */
  midi: number;
  /** 0-127. */
  velocity: number;
}

export interface ContourFrame {
  time: number;
  /** Fractional MIDI, or NaN where the frame is unvoiced. */
  midi: number;
  rms: number;
  aperiodicity: number;
}

export interface AnalysisResult {
  contour: ContourFrame[];
  notes: Note[];
  duration: number;
  sampleRate: number;
  /** Peak RMS seen, used to normalize the scope display. */
  peak: number;
}

export type Grid = 'off' | '1/16' | '1/8' | '1/4';
export type Scale = 'off' | 'chromatic' | 'major' | 'minor' | 'pentatonic';

export interface QuantizeSettings {
  grid: Grid;
  scale: Scale;
  root: number; // 0-11, C = 0
  bpm: number;
}
