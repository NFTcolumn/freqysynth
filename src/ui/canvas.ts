export interface Surface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
}

/** Size the backing store to device pixels so 1px rules stay 1px and never blur. */
export function fitCanvas(canvas: HTMLCanvasElement): Surface | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));

  if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
    canvas.width = width * ratio;
    canvas.height = height * ratio;
  }

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, width, height };
}

export function clear(surface: Surface) {
  surface.ctx.fillStyle = '#000';
  surface.ctx.fillRect(0, 0, surface.width, surface.height);
}
