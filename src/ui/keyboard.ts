/**
 * Playable keyboard — on-screen for touch, QWERTY-mapped for desktop.
 *
 * Layout follows the tracker/DAW convention (home row is the white keys, the row
 * above holds the black keys where they physically sit), so anyone who has used a
 * soft synth already knows the fingering.
 *
 * Deliberately avoids R, Z, X and Space: those are already record, octave down,
 * octave up and transport. A key that plays a note *and* arms the recorder would be
 * the kind of collision you only find mid-performance.
 */

const WHITE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_LAYOUT: { offset: number; afterWhite: number }[] = [
  { offset: 1, afterWhite: 0 },
  { offset: 3, afterWhite: 1 },
  { offset: 6, afterWhite: 3 },
  { offset: 8, afterWhite: 4 },
  { offset: 10, afterWhite: 5 },
];

/**
 * One octave, A through J. Physical `event.code` values, so the mapping survives
 * non-QWERTY layouts. Range beyond this octave is reached with the octave controls
 * rather than by extending the mapping across the whole keyboard.
 */
const KEY_MAP: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5,
  KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
};

const KEY_LABELS: Record<number, string> = {
  0: 'A', 1: 'W', 2: 'S', 3: 'E', 4: 'D', 5: 'F',
  6: 'T', 7: 'G', 8: 'Y', 9: 'H', 10: 'U', 11: 'J',
};

const OCTAVES = 1;
const MIN_BASE = 24;
const MAX_BASE = 96;

export interface KeyboardCallbacks {
  onNoteOn(midi: number): void;
  onNoteOff(midi: number): void;
  onOctaveChange(base: number): void;
}

export class Keyboard {
  private base = 60;
  private readonly keyEls = new Map<number, HTMLElement>();
  /** Semitone offset per active pointer, so multi-touch chords release independently. */
  private readonly pointerNotes = new Map<number, number>();
  private readonly heldKeys = new Set<string>();
  private readonly sounding = new Set<number>();
  private octaveLabel: HTMLElement | null = null;

  constructor(private readonly host: HTMLElement, private readonly cb: KeyboardCallbacks) {
    this.render();
    this.bindComputerKeys();
  }

  get baseNote(): number {
    return this.base;
  }

  private render() {
    this.host.innerHTML = '';
    this.keyEls.clear();

    const bar = document.createElement('div');
    bar.className = 'keys__bar';

    const label = document.createElement('span');
    label.className = 'keys__oct';
    this.octaveLabel = label;

    const down = document.createElement('button');
    down.type = 'button';
    down.textContent = 'OCT −';
    down.addEventListener('click', () => this.shiftOctave(-12));

    const up = document.createElement('button');
    up.type = 'button';
    up.textContent = 'OCT +';
    up.addEventListener('click', () => this.shiftOctave(12));

    const hint = document.createElement('span');
    hint.className = 'keys__hint';
    hint.textContent = 'A W S E D F T G Y H U J K  ·  Z / X OCTAVE';

    bar.append(label, down, up, hint);

    const bed = document.createElement('div');
    bed.className = 'keys__bed';

    const whites = document.createElement('div');
    whites.className = 'keys__whites';

    const octaves = OCTAVES;
    const whiteCount = WHITE_OFFSETS.length * octaves + 1;
    for (let i = 0; i < whiteCount; i++) {
      const octave = Math.floor(i / WHITE_OFFSETS.length);
      const offset = WHITE_OFFSETS[i % WHITE_OFFSETS.length] + octave * 12;
      whites.append(this.makeKey(offset, 'white'));
    }

    const blacks = document.createElement('div');
    blacks.className = 'keys__blacks';
    // Positioned as a percentage of the white-key track so the black keys stay glued
    // to the correct seams at any width.
    const unit = 100 / whiteCount;
    for (let octave = 0; octave < octaves; octave++) {
      for (const spec of BLACK_LAYOUT) {
        const offset = spec.offset + octave * 12;
        const key = this.makeKey(offset, 'black');
        const index = spec.afterWhite + octave * WHITE_OFFSETS.length;
        // `left` marks the seam; the CSS translateX(-50%) centres the key on it.
        key.style.left = `${(index + 1) * unit}%`;
        key.style.width = `${unit * 0.58}%`;
        blacks.append(key);
      }
    }

    bed.append(whites, blacks);
    this.host.append(bar, bed);
    this.paintOctave();
  }

  private makeKey(offset: number, kind: 'white' | 'black'): HTMLElement {
    const key = document.createElement('div');
    key.className = `key key--${kind}`;
    key.dataset.offset = String(offset);
    key.setAttribute('role', 'button');
    key.setAttribute('aria-label', `Play ${offset}`);

    const cap = document.createElement('span');
    cap.className = 'key__cap';
    cap.textContent = KEY_LABELS[offset] ?? '';
    key.append(cap);

    key.addEventListener('pointerdown', (event) => {
      // Sound first, capture second. setPointerCapture throws if the pointer is no
      // longer active, and letting that abort the handler would swallow the note —
      // the capture only improves drag tracking, it is not what makes the key work.
      this.pointerNotes.set(event.pointerId, offset);
      this.press(offset);
      try {
        key.setPointerCapture(event.pointerId);
      } catch {
        /* pointer already gone; the note still plays and releases on pointerup */
      }
      event.preventDefault();
    });

    const lift = (event: PointerEvent) => {
      const held = this.pointerNotes.get(event.pointerId);
      if (held === undefined) return;
      this.pointerNotes.delete(event.pointerId);
      this.release(held);
    };
    key.addEventListener('pointerup', lift);
    key.addEventListener('pointercancel', lift);

    // Sliding off a key while held should stop it, so a glissando does not leave a
    // trail of stuck notes behind it.
    key.addEventListener('pointerleave', (event) => {
      if (this.pointerNotes.get(event.pointerId) === offset) lift(event);
    });

    this.keyEls.set(offset, key);
    return key;
  }

  private bindComputerKeys() {
    window.addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLElement && /INPUT|TEXTAREA/.test(event.target.tagName)) return;

      if (event.code === 'KeyZ') { this.shiftOctave(-12); event.preventDefault(); return; }
      if (event.code === 'KeyX') { this.shiftOctave(12); event.preventDefault(); return; }

      const offset = KEY_MAP[event.code];
      if (offset === undefined) return;
      // Holding a key auto-repeats keydown; without this guard it would retrigger the
      // envelope dozens of times a second instead of sustaining.
      if (event.repeat || this.heldKeys.has(event.code)) return;
      this.heldKeys.add(event.code);
      this.press(offset);
      event.preventDefault();
    });

    window.addEventListener('keyup', (event) => {
      const offset = KEY_MAP[event.code];
      if (offset === undefined) return;
      this.heldKeys.delete(event.code);
      this.release(offset);
    });

    // Losing focus mid-chord never delivers keyup, which would sustain forever.
    window.addEventListener('blur', () => this.panic());
  }

  private press(offset: number) {
    if (this.sounding.has(offset)) return;
    this.sounding.add(offset);
    this.keyEls.get(offset)?.classList.add('is-down');
    this.cb.onNoteOn(this.base + offset);
  }

  private release(offset: number) {
    if (!this.sounding.has(offset)) return;
    this.sounding.delete(offset);
    this.keyEls.get(offset)?.classList.remove('is-down');
    this.cb.onNoteOff(this.base + offset);
  }

  private shiftOctave(delta: number) {
    const next = Math.min(MAX_BASE, Math.max(MIN_BASE, this.base + delta));
    if (next === this.base) return;
    // Release against the old base before moving, or the note-off targets a pitch that
    // was never started and the original hangs.
    this.panic();
    this.base = next;
    this.paintOctave();
    this.cb.onOctaveChange(next);
  }

  private paintOctave() {
    if (this.octaveLabel) this.octaveLabel.textContent = `C${Math.floor(this.base / 12) - 1}`;
  }

  /** Release everything. Used on blur, octave change and transport stop. */
  panic() {
    for (const offset of [...this.sounding]) this.release(offset);
    this.pointerNotes.clear();
    this.heldKeys.clear();
  }
}
