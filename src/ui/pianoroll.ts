import type { Note } from '../dsp/types';
import { fitCanvas, clear } from './canvas';

const EDGE_GRAB_PX = 7;
const MIN_DURATION = 0.03;
const LONG_PRESS_MS = 550;
const LONG_PRESS_SLOP_PX = 8;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

type DragMode = 'move' | 'resize';

interface Drag {
  mode: DragMode;
  id: string;
  pointerX: number;
  pointerY: number;
  startNote: Note;
}

export class PianoRoll {
  private notes: Note[] = [];
  private duration = 1;
  private lo = 48;
  private hi = 72;
  private drag: Drag | null = null;
  private playhead: number | null = null;
  private pressTimer: number | null = null;

  /**
   * Fired continuously while dragging so counters track the edit, and again with
   * `committed` once the gesture ends — that is the point at which it is safe to
   * reschedule playback.
   */
  onEdit: ((notes: Note[], committed: boolean) => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.canvas.addEventListener('pointerdown', this.handleDown);
    this.canvas.addEventListener('pointermove', this.handleMove);
    this.canvas.addEventListener('pointerup', this.handleUp);
    this.canvas.addEventListener('pointercancel', this.handleUp);
    this.canvas.addEventListener('dblclick', this.handleDoubleClick);
  }

  setNotes(notes: Note[], duration: number) {
    this.notes = notes;
    this.duration = Math.max(0.5, duration);
    this.computeRange();
    this.draw();
  }

  setPlayhead(position: number | null) {
    this.playhead = position;
    this.draw();
  }

  getNotes(): Note[] {
    return this.notes;
  }

  private computeRange() {
    if (this.notes.length === 0) {
      this.lo = 48;
      this.hi = 72;
      return;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const note of this.notes) {
      lo = Math.min(lo, note.midi);
      hi = Math.max(hi, note.midi);
    }
    // Always show at least two octaves so dragging a note has somewhere to go.
    const centre = (lo + hi) / 2;
    const span = Math.max(24, hi - lo + 6);
    this.lo = Math.floor(centre - span / 2);
    this.hi = Math.ceil(centre + span / 2);
  }

  private geometry() {
    const rect = this.canvas.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      rowHeight: rect.height / (this.hi - this.lo + 1),
    };
  }

  private toX(time: number, width: number) {
    return (time / this.duration) * width;
  }

  private toY(midi: number, height: number) {
    const rows = this.hi - this.lo + 1;
    return height - ((Math.round(midi) - this.lo + 1) / rows) * height;
  }

  private hitTest(x: number, y: number): { note: Note; mode: DragMode } | null {
    const { width, height, rowHeight } = this.geometry();
    // Reverse order so the topmost drawn note wins an overlap.
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const note = this.notes[i];
      const nx = this.toX(note.start, width);
      const nw = Math.max(3, this.toX(note.duration, width));
      const ny = this.toY(note.midi, height);
      if (x >= nx && x <= nx + nw && y >= ny && y <= ny + rowHeight) {
        return { note, mode: x >= nx + nw - EDGE_GRAB_PX ? 'resize' : 'move' };
      }
    }
    return null;
  }

  private localPoint(event: PointerEvent | MouseEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private handleDown = (event: PointerEvent) => {
    const { x, y } = this.localPoint(event);
    const hit = this.hitTest(x, y);
    if (!hit) return;
    this.drag = { mode: hit.mode, id: hit.note.id, pointerX: x, pointerY: y, startNote: { ...hit.note } };
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* capture is an enhancement; the drag still tracks via pointermove */
    }

    // Long-press deletes. Double-click is the desktop gesture, but it has no touch
    // equivalent — double-tap is claimed by the browser's zoom — which left notes
    // undeletable on a phone entirely.
    this.pressTimer = window.setTimeout(() => {
      if (!this.drag || this.drag.id !== hit.note.id) return;
      this.notes = this.notes.filter((n) => n.id !== hit.note.id);
      this.drag = null;
      this.pressTimer = null;
      if (navigator.vibrate) navigator.vibrate(15);
      this.draw();
      this.onEdit?.(this.notes, true);
    }, LONG_PRESS_MS);

    event.preventDefault();
  };

  private cancelLongPress() {
    if (this.pressTimer !== null) {
      clearTimeout(this.pressTimer);
      this.pressTimer = null;
    }
  }

  private handleMove = (event: PointerEvent) => {
    const { x, y } = this.localPoint(event);

    if (!this.drag) {
      const hit = this.hitTest(x, y);
      this.canvas.style.cursor = !hit ? 'crosshair' : hit.mode === 'resize' ? 'ew-resize' : 'move';
      return;
    }

    // Any real movement means this is a drag, not a long press.
    if (Math.abs(x - this.drag.pointerX) > LONG_PRESS_SLOP_PX || Math.abs(y - this.drag.pointerY) > LONG_PRESS_SLOP_PX) {
      this.cancelLongPress();
    }

    const { width, rowHeight } = this.geometry();
    const note = this.notes.find((n) => n.id === this.drag!.id);
    if (!note) return;

    const secondsPerPx = this.duration / width;

    if (this.drag.mode === 'resize') {
      const delta = (x - this.drag.pointerX) * secondsPerPx;
      note.duration = Math.max(MIN_DURATION, this.drag.startNote.duration + delta);
    } else {
      const semitones = Math.round((this.drag.pointerY - y) / rowHeight);
      note.midi = Math.max(0, Math.min(127, Math.round(this.drag.startNote.midi) + semitones));
      const delta = (x - this.drag.pointerX) * secondsPerPx;
      note.start = Math.max(0, this.drag.startNote.start + delta);
    }

    this.draw();
    this.onEdit?.(this.notes, false);
  };

  private handleUp = (event: PointerEvent) => {
    this.cancelLongPress();
    if (!this.drag) return;
    this.drag = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    this.onEdit?.(this.notes, true);
  };

  /* Double-click rather than single-click to delete: a single click cannot be told
     apart from the start of a drag, and losing a note on every failed drag is worse
     than the extra click. */
  private handleDoubleClick = (event: MouseEvent) => {
    const { x, y } = this.localPoint(event);
    const hit = this.hitTest(x, y);
    if (!hit) return;
    this.notes = this.notes.filter((n) => n.id !== hit.note.id);
    this.draw();
    this.onEdit?.(this.notes, true);
  };

  draw() {
    const surface = fitCanvas(this.canvas);
    if (!surface) return;
    const { ctx, width, height } = surface;
    clear(surface);

    const rows = this.hi - this.lo + 1;
    const rowHeight = height / rows;

    // Octave rules only — a rule per semitone turns the panel into a grey field.
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.22;
    for (let midi = this.lo; midi <= this.hi; midi++) {
      if (midi % 12 !== 0) continue;
      const y = Math.floor(this.toY(midi, height) + rowHeight) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = '#fff';
      ctx.font = '9px ui-monospace, Menlo, monospace';
      ctx.fillText(noteName(midi), 3, y - 3);
      ctx.globalAlpha = 0.22;
    }

    // Second markers.
    ctx.globalAlpha = 0.16;
    for (let second = 1; second < this.duration; second++) {
      const x = Math.floor(this.toX(second, width)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    if (this.notes.length === 0) {
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = '#fff';
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.fillText('NO NOTES YET — RECORD A HUM', 10, height / 2);
      return;
    }

    // Solid white blocks. Velocity reads as height inset, keeping the palette at two colours.
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    for (const note of this.notes) {
      const x = this.toX(note.start, width);
      const w = Math.max(3, this.toX(note.duration, width));
      const y = this.toY(note.midi, height);
      const inset = (1 - note.velocity / 127) * (rowHeight * 0.35);
      ctx.fillRect(Math.floor(x), Math.floor(y + inset), Math.ceil(w) - 1, Math.max(2, Math.ceil(rowHeight - inset * 2) - 1));
    }

    if (this.playhead !== null) {
      const x = Math.floor(this.toX(this.playhead, width)) + 0.5;
      ctx.strokeStyle = '#fff';
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  }
}
