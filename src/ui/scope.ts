import type { ContourFrame } from '../dsp/types';
import { fitCanvas, clear } from './canvas';

export class Scope {
  constructor(private readonly canvas: HTMLCanvasElement) {}

  drawWaveform(samples: Float32Array) {
    const surface = fitCanvas(this.canvas);
    if (!surface) return;
    const { ctx, width, height } = surface;
    clear(surface);

    const mid = Math.floor(height / 2) + 0.5;
    ctx.strokeStyle = '#fff';
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.beginPath();
    const stride = Math.max(1, Math.floor(samples.length / width));
    for (let x = 0; x < width; x++) {
      const index = Math.min(samples.length - 1, x * stride);
      const y = mid - samples[index] * (height / 2 - 4);
      if (x === 0) ctx.moveTo(x + 0.5, y);
      else ctx.lineTo(x + 0.5, y);
    }
    ctx.stroke();
  }

  /**
   * The signature view: the raw pitch contour as a hard white trace, with the
   * unvoiced gaps left genuinely empty. Seeing the scoops between notes is what
   * makes MONO GLIDE legible as a feature rather than a mystery toggle.
   */
  drawContour(contour: ContourFrame[], playhead: number | null, duration: number) {
    const surface = fitCanvas(this.canvas);
    if (!surface) return;
    const { ctx, width, height } = surface;
    clear(surface);

    const voiced = contour.filter((f) => !Number.isNaN(f.midi));
    if (voiced.length === 0) return;

    let lo = Infinity;
    let hi = -Infinity;
    for (const frame of voiced) {
      if (frame.midi < lo) lo = frame.midi;
      if (frame.midi > hi) hi = frame.midi;
    }
    const pad = Math.max(2, (hi - lo) * 0.15);
    lo -= pad;
    hi += pad;

    const toX = (time: number) => (time / duration) * width;
    const toY = (midi: number) => height - ((midi - lo) / (hi - lo)) * height;

    // Semitone rules behind the trace — structure that encodes actual pitch, not decoration.
    ctx.globalAlpha = 0.18;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    for (let midi = Math.ceil(lo); midi <= hi; midi++) {
      if (midi % 12 !== 0) continue;
      const y = Math.floor(toY(midi)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let penDown = false;
    for (const frame of contour) {
      if (Number.isNaN(frame.midi)) {
        penDown = false;
        continue;
      }
      const x = toX(frame.time);
      const y = toY(frame.midi);
      if (!penDown) {
        ctx.moveTo(x, y);
        penDown = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    if (playhead !== null) {
      const x = Math.floor(toX(playhead)) + 0.5;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  }

  blank() {
    const surface = fitCanvas(this.canvas);
    if (surface) clear(surface);
  }
}
