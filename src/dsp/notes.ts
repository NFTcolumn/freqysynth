import type { ContourFrame, Note, QuantizeSettings, Scale } from './types';

let idCounter = 0;
const nextId = () => `n${(idCounter++).toString(36)}`;

/**
 * Median filter over the cents contour.
 *
 * Single-frame octave jumps are the dominant YIN failure on voice — one bad frame
 * lands 1200 cents away and would otherwise split a held note into three. A median
 * (not a mean) removes those outright without smearing genuine note transitions,
 * which is exactly the tradeoff we want here.
 */
export function medianFilter(contour: ContourFrame[], radius = 2): ContourFrame[] {
  const out = contour.map((f) => ({ ...f }));
  const scratch: number[] = [];

  for (let i = 0; i < contour.length; i++) {
    if (Number.isNaN(contour[i].midi)) continue;
    scratch.length = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(contour.length - 1, i + radius); j++) {
      const v = contour[j].midi;
      if (!Number.isNaN(v)) scratch.push(v);
    }
    if (scratch.length === 0) continue;
    scratch.sort((a, b) => a - b);
    out[i].midi = scratch[Math.floor(scratch.length / 2)];
  }
  return out;
}

/**
 * Collapse a frame-rate pitch contour into discrete notes.
 *
 * A note ends when either the gate closes for longer than GAP_MS (a breath or a
 * rest) or the pitch holds more than PITCH_DELTA_CENTS away from the running note
 * for longer than SUSTAIN_MS. The sustain requirement is what keeps vibrato and
 * scoops from shattering a single held note into a stream of fragments.
 */
export function segment(
  contour: ContourFrame[],
  opts?: { gapMs?: number; sustainMs?: number; centsDelta?: number; minNoteMs?: number }
): Note[] {
  const gapMs = opts?.gapMs ?? 80;
  const sustainMs = opts?.sustainMs ?? 60;
  const centsDelta = opts?.centsDelta ?? 70;
  const minNoteMs = opts?.minNoteMs ?? 50;

  const notes: Note[] = [];
  let current: { start: number; end: number; pitches: number[]; rmsSum: number; n: number } | null = null;
  let lastVoicedTime = -Infinity;
  let deviationStart: number | null = null;

  const flush = (endTime: number) => {
    if (!current) return;
    const duration = endTime - current.start;
    if (duration * 1000 >= minNoteMs && current.pitches.length > 0) {
      const sorted = [...current.pitches].sort((a, b) => a - b);
      const midi = sorted[Math.floor(sorted.length / 2)];
      const avgRms = current.rmsSum / current.n;
      notes.push({
        id: nextId(),
        start: current.start,
        duration,
        midi,
        velocity: rmsToVelocity(avgRms),
      });
    }
    current = null;
  };

  for (const frame of contour) {
    const voiced = !Number.isNaN(frame.midi);

    if (!voiced) {
      if (current && (frame.time - lastVoicedTime) * 1000 > gapMs) flush(lastVoicedTime);
      continue;
    }

    if (!current) {
      current = { start: frame.time, end: frame.time, pitches: [frame.midi], rmsSum: frame.rms, n: 1 };
      deviationStart = null;
      lastVoicedTime = frame.time;
      continue;
    }

    // Gap since the last voiced frame closes the note even if pitch is unchanged.
    if ((frame.time - lastVoicedTime) * 1000 > gapMs) {
      flush(lastVoicedTime);
      current = { start: frame.time, end: frame.time, pitches: [frame.midi], rmsSum: frame.rms, n: 1 };
      deviationStart = null;
      lastVoicedTime = frame.time;
      continue;
    }

    const reference = median(current.pitches);
    const cents = Math.abs(frame.midi - reference) * 100;

    if (cents > centsDelta) {
      if (deviationStart === null) deviationStart = frame.time;
      if ((frame.time - deviationStart) * 1000 >= sustainMs) {
        // Sustained move — commit the old note, open a new one at the deviation point.
        flush(deviationStart);
        current = { start: deviationStart, end: frame.time, pitches: [frame.midi], rmsSum: frame.rms, n: 1 };
        deviationStart = null;
      }
    } else {
      deviationStart = null;
      current.pitches.push(frame.midi);
      current.rmsSum += frame.rms;
      current.n++;
      current.end = frame.time;
    }

    lastVoicedTime = frame.time;
  }

  flush(lastVoicedTime);
  return notes;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function rmsToVelocity(value: number): number {
  // Map through dB rather than linearly — linear RMS puts almost every hum in the
  // bottom fifth of the velocity range and the dynamics vanish.
  const db = 20 * Math.log10(Math.max(value, 1e-6));
  const normalized = (db + 60) / 60; // -60dB .. 0dB -> 0 .. 1
  return Math.round(Math.min(127, Math.max(1, normalized * 127)));
}

const SCALE_MASKS: Record<Exclude<Scale, 'off'>, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
};

const GRID_DIVISIONS: Record<string, number> = {
  '1/16': 4,
  '1/8': 2,
  '1/4': 1,
};

/**
 * Non-destructive: always derived from the raw segmented notes, never applied in
 * place, so changing the grid or scale re-derives from the original performance
 * instead of compounding earlier snapping.
 */
export function quantize(raw: Note[], settings: QuantizeSettings): Note[] {
  const { grid, scale, root, bpm } = settings;
  const beat = 60 / bpm;

  return raw.map((note) => {
    let { start, duration, midi } = note;

    if (grid !== 'off') {
      const step = beat / GRID_DIVISIONS[grid];
      start = Math.round(start / step) * step;
      duration = Math.max(step, Math.round(duration / step) * step);
    }

    if (scale !== 'off') {
      midi = snapToScale(midi, scale, root);
    } else {
      midi = Math.round(midi);
    }

    return { ...note, start, duration, midi };
  });
}

function snapToScale(midi: number, scale: Exclude<Scale, 'off'>, root: number): number {
  const mask = SCALE_MASKS[scale];
  const rounded = Math.round(midi);
  const octave = Math.floor((rounded - root) / 12);
  const degree = ((rounded - root) % 12 + 12) % 12;

  let best = mask[0];
  let bestDistance = Infinity;
  for (const candidate of mask) {
    // Compare against the neighbouring octave too, or notes just below the root snap
    // upward by an octave instead of down to the nearest scale tone.
    for (const shift of [-12, 0, 12]) {
      const distance = Math.abs(degree - (candidate + shift));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate + shift;
      }
    }
  }
  return root + octave * 12 + best;
}
