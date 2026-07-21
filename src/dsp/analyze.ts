import { Yin, rms, hzToMidi } from './yin';
import { medianFilter, segment } from './notes';
import type { AnalysisResult, ContourFrame } from './types';

export const FRAME_SIZE = 2048;
export const HOP_SIZE = 512; // 75% overlap
export const APERIODICITY_MAX = 0.15;

export function analyze(samples: Float32Array, sampleRate: number): AnalysisResult {
  const yin = new Yin(sampleRate, FRAME_SIZE, { threshold: APERIODICITY_MAX });
  const frames: ContourFrame[] = [];
  const frame = new Float32Array(FRAME_SIZE);

  const frameCount = Math.max(0, Math.floor((samples.length - FRAME_SIZE) / HOP_SIZE) + 1);
  const amplitudes = new Float32Array(frameCount);

  // Pass 1 — amplitude only, so the noise floor is derived from the whole take.
  for (let i = 0; i < frameCount; i++) {
    frame.set(samples.subarray(i * HOP_SIZE, i * HOP_SIZE + FRAME_SIZE));
    amplitudes[i] = rms(frame);
  }

  const noiseFloor = estimateNoiseFloor(amplitudes);
  let peak = 0;

  // Pass 2 — pitch only on frames that clear the gate. Running YIN on silence is both
  // wasted work and a source of spurious low-confidence pitches.
  for (let i = 0; i < frameCount; i++) {
    const time = (i * HOP_SIZE) / sampleRate;
    const amplitude = amplitudes[i];
    if (amplitude > peak) peak = amplitude;

    if (amplitude < noiseFloor) {
      frames.push({ time, midi: NaN, rms: amplitude, aperiodicity: 1 });
      continue;
    }

    frame.set(samples.subarray(i * HOP_SIZE, i * HOP_SIZE + FRAME_SIZE));
    const { frequency, aperiodicity } = yin.detect(frame);

    frames.push({
      time,
      midi: frequency > 0 && aperiodicity <= APERIODICITY_MAX ? hzToMidi(frequency) : NaN,
      rms: amplitude,
      aperiodicity,
    });
  }

  const contour = medianFilter(frames, 2);
  const notes = segment(contour);

  return { contour, notes, duration: samples.length / sampleRate, sampleRate, peak };
}

/**
 * The spec called for calibrating from the first 200ms of silence, but people start
 * humming immediately often enough that that alone mis-gates a whole take. A low
 * percentile of the full amplitude distribution finds the quiet parts wherever they
 * actually are; the leading window is still consulted and wins when it is quieter,
 * which is the case when the user does leave a clean lead-in.
 */
export function estimateNoiseFloor(amplitudes: Float32Array): number {
  if (amplitudes.length === 0) return 0.005;

  const sorted = Float32Array.from(amplitudes).sort();
  const percentile15 = sorted[Math.floor(sorted.length * 0.15)];

  const leadInFrames = Math.min(amplitudes.length, Math.ceil((0.2 * 44100) / HOP_SIZE));
  let leadInSum = 0;
  for (let i = 0; i < leadInFrames; i++) leadInSum += amplitudes[i];
  const leadIn = leadInSum / leadInFrames;

  const base = Math.min(percentile15, leadIn);
  // 3x headroom over the floor, clamped so a clean signal still gates something and a
  // noisy room does not gate away the entire performance.
  return Math.min(0.08, Math.max(0.004, base * 3));
}
