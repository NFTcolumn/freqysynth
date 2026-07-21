/**
 * YIN fundamental frequency estimator.
 *
 * de Cheveigne & Kawahara (2002). Chosen over FFT peak-picking because peak-picking
 * octave-errors constantly on voiced humming: the first harmonic of a hum is often
 * louder than the fundamental, so the spectral peak is a fifth or an octave above
 * the note the person actually sang.
 *
 * Returns aperiodicity alongside f0 so callers can gate out unvoiced frames rather
 * than treating breath noise as pitch.
 */

export interface YinResult {
  /** Hz, or 0 when no periodic candidate was found. */
  frequency: number;
  /** Normalized difference at the chosen lag. Lower is more confidently periodic. */
  aperiodicity: number;
}

const NO_PITCH: YinResult = { frequency: 0, aperiodicity: 1 };

export class Yin {
  private readonly sampleRate: number;
  private readonly threshold: number;
  private readonly minLag: number;
  private readonly maxLag: number;
  private readonly diff: Float32Array;
  private readonly cmnd: Float32Array;

  constructor(sampleRate: number, frameSize: number, opts?: { threshold?: number; minHz?: number; maxHz?: number }) {
    this.sampleRate = sampleRate;
    this.threshold = opts?.threshold ?? 0.15;

    // Human hum realistically spans ~65Hz (low male) to ~1100Hz (high female falsetto).
    // Clamping the lag search here is both a speed win and an octave-error guard.
    const minHz = opts?.minHz ?? 65;
    const maxHz = opts?.maxHz ?? 1100;

    const halfFrame = Math.floor(frameSize / 2);
    this.minLag = Math.max(2, Math.floor(sampleRate / maxHz));
    this.maxLag = Math.min(halfFrame, Math.ceil(sampleRate / minHz));

    this.diff = new Float32Array(this.maxLag + 1);
    this.cmnd = new Float32Array(this.maxLag + 1);
  }

  detect(frame: Float32Array): YinResult {
    const { diff, cmnd, minLag, maxLag, threshold } = this;
    const window = frame.length - maxLag;
    if (window <= 0) return NO_PITCH;

    // Step 1 — squared difference function.
    diff[0] = 0;
    for (let lag = 1; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < window; i++) {
        const delta = frame[i] - frame[i + lag];
        sum += delta * delta;
      }
      diff[lag] = sum;
    }

    // Step 2 — cumulative mean normalized difference. This is what stops lag=0 from
    // trivially winning and removes the need for an absolute amplitude threshold.
    cmnd[0] = 1;
    let runningSum = 0;
    for (let lag = 1; lag <= maxLag; lag++) {
      runningSum += diff[lag];
      cmnd[lag] = runningSum > 0 ? (diff[lag] * lag) / runningSum : 1;
    }

    // Step 3 — absolute threshold. Take the FIRST dip below threshold, not the global
    // minimum: the global minimum is frequently an octave-down multiple of the true lag.
    let chosen = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (cmnd[lag] < threshold) {
        // Walk to the local bottom of this dip.
        while (lag + 1 <= maxLag && cmnd[lag + 1] < cmnd[lag]) lag++;
        chosen = lag;
        break;
      }
    }

    if (chosen === -1) return NO_PITCH;

    // Step 4 — parabolic interpolation for sub-sample lag precision. Without this the
    // pitch quantizes to sample-rate/lag steps, which is audibly steppy up high.
    const refined = this.interpolate(chosen);
    const frequency = this.sampleRate / refined;
    if (frequency < 20 || frequency > this.sampleRate / 2) return NO_PITCH;

    return { frequency, aperiodicity: cmnd[chosen] };
  }

  private interpolate(lag: number): number {
    const { cmnd, maxLag } = this;
    if (lag <= 0 || lag >= maxLag) return lag;
    const prev = cmnd[lag - 1];
    const here = cmnd[lag];
    const next = cmnd[lag + 1];
    const denom = 2 * (2 * here - next - prev);
    if (denom === 0) return lag;
    return lag + (next - prev) / denom;
  }
}

/** RMS of a frame — the amplitude signal used for gating and for note velocity. */
export function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
