import type { ContourFrame } from '../dsp/types';
import { midiToHz } from '../dsp/yin';

export interface GlideCurves {
  pitch: Float32Array;
  gate: Float32Array;
  duration: number;
}

const CURVE_RATE = 200; // points per second — well above the ear's pitch-tracking limit

/**
 * Resample the sparse, gap-riddled analysis contour into the dense uniform arrays
 * setValueCurveAtTime requires.
 *
 * Unvoiced gaps hold the last valid pitch rather than dropping to zero: a frequency
 * of 0 is not a rest, it is a DC oscillator that thumps on the way back up. The gate
 * curve carries silence instead, which is what actually makes rests sound like rests.
 */
export function buildGlideCurves(contour: ContourFrame[], octave: number, peak: number): GlideCurves | null {
  const voiced = contour.filter((f) => !Number.isNaN(f.midi));
  if (voiced.length < 2) return null;

  const duration = contour[contour.length - 1].time + 0.05;
  const points = Math.max(2, Math.ceil(duration * CURVE_RATE));
  const pitch = new Float32Array(points);
  const gate = new Float32Array(points);

  let lastMidi = voiced[0].midi;
  let cursor = 0;

  for (let i = 0; i < points; i++) {
    const time = (i / (points - 1)) * duration;
    while (cursor < contour.length - 1 && contour[cursor + 1].time <= time) cursor++;
    const frame = contour[cursor];

    if (!Number.isNaN(frame.midi)) lastMidi = frame.midi;
    pitch[i] = midiToHz(lastMidi + octave * 12);

    const voicedHere = !Number.isNaN(frame.midi);
    const normalized = peak > 0 ? Math.min(1, frame.rms / peak) : 0;
    gate[i] = voicedHere ? Math.pow(normalized, 0.6) * 0.3 : 0;
  }

  smooth(gate, 4);
  return { pitch, gate, duration };
}

/** Box-smooth the gate so note edges ramp over ~20ms instead of stepping and clicking. */
function smooth(values: Float32Array, radius: number) {
  const copy = Float32Array.from(values);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += copy[j];
      count++;
    }
    values[i] = sum / count;
  }
}
