import {
  DRUM_VOICES, PATTERN_SLOTS, STEP_LENGTHS,
  type DrumVoice, type Pattern,
} from '../audio/drums';

export interface StepGridState {
  patterns: Pattern[];
  active: number;
  song: number[];
  songMode: boolean;
}

export interface StepGridCallbacks {
  onChange(): void;
  onAudition(voice: DrumVoice): void;
  onSelectPattern(index: number): void;
  onSongModeChange(on: boolean): void;
}

export class StepGrid {
  private cells = new Map<string, HTMLButtonElement>();
  private lastKey = '';
  private lanesHost!: HTMLElement;
  private rulerHost!: HTMLElement;
  private slotButtons: HTMLButtonElement[] = [];
  private lengthButtons: HTMLButtonElement[] = [];
  private songHost!: HTMLElement;
  private songModeBtn!: HTMLButtonElement;

  constructor(
    private readonly host: HTMLElement,
    private state: StepGridState,
    private readonly cb: StepGridCallbacks
  ) {
    this.renderShell();
    this.renderLanes();
    this.renderSong();
  }

  setState(state: StepGridState) {
    this.state = state;
    this.renderLanes();
    this.renderSong();
    this.paintChrome();
  }

  private get pattern(): Pattern {
    return this.state.patterns[this.state.active];
  }

  private renderShell() {
    this.host.innerHTML = '';

    const bar = document.createElement('div');
    bar.className = 'grid__bar';

    // --- pattern slots ---
    const slots = document.createElement('div');
    slots.className = 'segmented';
    const slotLabel = document.createElement('span');
    slotLabel.textContent = 'PATTERN';
    slots.append(slotLabel);
    PATTERN_SLOTS.forEach((name, index) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = name;
      b.addEventListener('click', () => {
        this.state.active = index;
        this.cb.onSelectPattern(index);
        this.renderLanes();
        this.paintChrome();
      });
      this.slotButtons.push(b);
      slots.append(b);
    });

    // --- pattern length ---
    const lengths = document.createElement('div');
    lengths.className = 'segmented';
    const lenLabel = document.createElement('span');
    lenLabel.textContent = 'STEPS';
    lengths.append(lenLabel);
    for (const length of STEP_LENGTHS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = String(length);
      b.addEventListener('click', () => {
        this.pattern.length = length;
        this.renderLanes();
        this.paintChrome();
        this.cb.onChange();
      });
      this.lengthButtons.push(b);
      lengths.append(b);
    }

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'grid__clear';
    clear.textContent = 'CLEAR';
    clear.addEventListener('click', () => {
      for (const voice of DRUM_VOICES) this.pattern.lanes[voice].fill(false);
      this.renderLanes();
      this.cb.onChange();
    });

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'grid__clear';
    copy.textContent = 'COPY →';
    copy.title = 'Copy this pattern into the next slot';
    copy.addEventListener('click', () => {
      const next = (this.state.active + 1) % this.state.patterns.length;
      const target = this.state.patterns[next];
      target.length = this.pattern.length;
      for (const voice of DRUM_VOICES) target.lanes[voice] = [...this.pattern.lanes[voice]];
      this.state.active = next;
      this.cb.onSelectPattern(next);
      this.renderLanes();
      this.paintChrome();
      this.cb.onChange();
    });

    bar.append(slots, lengths, clear, copy);

    const scroller = document.createElement('div');
    scroller.className = 'grid__scroll';
    this.rulerHost = document.createElement('div');
    this.rulerHost.className = 'grid__ruler';
    this.lanesHost = document.createElement('div');
    this.lanesHost.className = 'grid__lanes';
    scroller.append(this.rulerHost, this.lanesHost);

    // --- song chain ---
    const songBar = document.createElement('div');
    songBar.className = 'grid__bar grid__bar--song';

    this.songModeBtn = document.createElement('button');
    this.songModeBtn.type = 'button';
    this.songModeBtn.className = 'tbtn';
    this.songModeBtn.textContent = 'SONG MODE';
    this.songModeBtn.addEventListener('click', () => {
      this.state.songMode = !this.state.songMode;
      this.cb.onSongModeChange(this.state.songMode);
      this.paintChrome();
    });

    this.songHost = document.createElement('div');
    this.songHost.className = 'song';

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'grid__clear';
    add.textContent = '+ BAR';
    add.addEventListener('click', () => {
      this.state.song.push(this.state.active);
      this.renderSong();
      this.cb.onChange();
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'grid__clear';
    remove.textContent = '− BAR';
    remove.addEventListener('click', () => {
      this.state.song.pop();
      this.renderSong();
      this.cb.onChange();
    });

    songBar.append(this.songModeBtn, add, remove, this.songHost);

    this.host.append(bar, scroller, songBar);
    this.paintChrome();
  }

  private renderLanes() {
    const length = this.pattern.length;
    this.cells.clear();
    this.lanesHost.innerHTML = '';
    this.rulerHost.innerHTML = '';

    // Cells stay a fixed width and the container scrolls, rather than shrinking to
    // fit — at 64 steps a fluid cell would be about six pixels wide.
    const template = `74px repeat(${length}, 26px)`;
    this.rulerHost.style.gridTemplateColumns = template;

    const spacer = document.createElement('span');
    spacer.className = 'grid__label';
    this.rulerHost.append(spacer);
    for (let step = 0; step < length; step++) {
      const tick = document.createElement('span');
      tick.className = 'grid__tick';
      // Only downbeats are numbered; labelling every step turns the ruler to noise.
      tick.textContent = step % 4 === 0 ? String(step / 4 + 1) : '';
      this.rulerHost.append(tick);
    }

    for (const voice of DRUM_VOICES) {
      const row = document.createElement('div');
      row.className = 'grid__row';
      row.style.gridTemplateColumns = template;

      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'grid__label grid__label--play';
      label.textContent = voice;
      label.title = `Preview ${voice}`;
      label.addEventListener('click', () => this.cb.onAudition(voice));
      row.append(label);

      for (let step = 0; step < length; step++) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'grid__cell';
        if (step % 4 === 0) cell.classList.add('is-downbeat');
        if (step % 16 === 0 && step > 0) cell.classList.add('is-bar');
        cell.setAttribute('aria-label', `${voice} step ${step + 1}`);
        const on = this.pattern.lanes[voice][step];
        cell.classList.toggle('is-on', on);
        cell.setAttribute('aria-pressed', String(on));
        cell.addEventListener('click', () => {
          const next = !this.pattern.lanes[voice][step];
          this.pattern.lanes[voice][step] = next;
          cell.classList.toggle('is-on', next);
          cell.setAttribute('aria-pressed', String(next));
          this.cb.onChange();
        });
        this.cells.set(`${voice}:${step}`, cell);
        row.append(cell);
      }
      this.lanesHost.append(row);
    }
  }

  private renderSong() {
    this.songHost.innerHTML = '';
    if (this.state.song.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'song__empty';
      empty.textContent = 'EMPTY — ADD BARS TO BUILD AN ARRANGEMENT';
      this.songHost.append(empty);
      return;
    }

    this.state.song.forEach((patternIndex, position) => {
      const slot = document.createElement('button');
      slot.type = 'button';
      slot.className = 'song__slot';
      slot.textContent = PATTERN_SLOTS[patternIndex] ?? '?';
      slot.title = `Bar ${position + 1} — click to cycle pattern`;
      slot.addEventListener('click', () => {
        this.state.song[position] = (this.state.song[position] + 1) % this.state.patterns.length;
        this.renderSong();
        this.cb.onChange();
      });
      this.songHost.append(slot);
    });
  }

  private paintChrome() {
    this.slotButtons.forEach((b, i) => b.classList.toggle('is-on', i === this.state.active));
    this.lengthButtons.forEach((b, i) =>
      b.classList.toggle('is-on', STEP_LENGTHS[i] === this.pattern.length)
    );
    this.songModeBtn.classList.toggle('is-on', this.state.songMode);
    this.songModeBtn.setAttribute('aria-pressed', String(this.state.songMode));
  }

  /**
   * Highlight the sounding column. Only paints when the pattern on screen is the one
   * actually playing, so song mode does not light phantom steps in a pattern you are
   * merely looking at.
   */
  setPlayPosition(pos: { patternIndex: number; step: number; chainIndex: number } | null) {
    const key = pos ? `${pos.patternIndex}:${pos.step}:${pos.chainIndex}` : '';
    if (key === this.lastKey) return;
    this.lastKey = key;

    const showStep = pos && pos.patternIndex === this.state.active ? pos.step : -1;
    for (const voice of DRUM_VOICES) {
      for (let i = 0; i < this.pattern.length; i++) {
        this.cells.get(`${voice}:${i}`)?.classList.toggle('is-playing', i === showStep);
      }
    }

    [...this.songHost.children].forEach((child, i) =>
      child.classList?.toggle('is-playing', !!pos && i === pos.chainIndex)
    );
  }
}
