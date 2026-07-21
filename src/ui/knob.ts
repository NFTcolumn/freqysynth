export interface KnobSpec {
  label: string;
  min: number;
  max: number;
  value: number;
  /** Exponential taper for frequency/time params, where linear feels dead at the bottom. */
  curve?: 'lin' | 'exp';
  step?: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}

export interface KnobHandle {
  el: HTMLElement;
  set(value: number, slam?: boolean): void;
  value(): number;
}

const ANGLE_RANGE = 270;

export function createKnob(spec: KnobSpec): KnobHandle {
  const el = document.createElement('div');
  el.className = 'knob';
  el.tabIndex = 0;
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', spec.label);

  const dial = document.createElement('div');
  dial.className = 'knob__dial';
  const indicator = document.createElement('i');
  indicator.className = 'knob__ind';
  dial.append(indicator);

  const label = document.createElement('span');
  label.className = 'knob__label';
  label.textContent = spec.label;

  const readout = document.createElement('span');
  readout.className = 'knob__value';

  el.append(dial, label, readout);

  let current = spec.value;

  const toNormalized = (value: number): number => {
    const { min, max } = spec;
    if (spec.curve === 'exp') {
      const lo = Math.log(Math.max(min, 1e-4));
      const hi = Math.log(max);
      return (Math.log(Math.max(value, 1e-4)) - lo) / (hi - lo);
    }
    return (value - min) / (max - min);
  };

  const fromNormalized = (normalized: number): number => {
    const { min, max } = spec;
    const clamped = Math.min(1, Math.max(0, normalized));
    if (spec.curve === 'exp') {
      const lo = Math.log(Math.max(min, 1e-4));
      const hi = Math.log(max);
      return Math.exp(lo + clamped * (hi - lo));
    }
    return min + clamped * (max - min);
  };

  const render = () => {
    const normalized = Math.min(1, Math.max(0, toNormalized(current)));
    const angle = -ANGLE_RANGE / 2 + normalized * ANGLE_RANGE;
    indicator.style.transform = `translateX(-50%) rotate(${angle}deg)`;
    readout.textContent = spec.format(current);
    el.setAttribute('aria-valuenow', String(Math.round(current * 1000) / 1000));
    el.setAttribute('aria-valuetext', spec.format(current));
  };

  const commit = (value: number, silent = false) => {
    const stepped = spec.step ? Math.round(value / spec.step) * spec.step : value;
    current = Math.min(spec.max, Math.max(spec.min, stepped));
    render();
    if (!silent) spec.onChange(current);
  };

  let dragging = false;
  let originY = 0;
  let originNormalized = 0;

  el.addEventListener('pointerdown', (event) => {
    dragging = true;
    originY = event.clientY;
    originNormalized = toNormalized(current);
    el.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  el.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    // 180px of travel spans the full range; shift drops that to a fifth for fine trims.
    const travel = event.shiftKey ? 900 : 180;
    const delta = (originY - event.clientY) / travel;
    commit(fromNormalized(originNormalized + delta));
  });

  const release = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(event.pointerId);
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);

  el.addEventListener('dblclick', () => commit(spec.value));

  el.addEventListener('keydown', (event) => {
    const coarse = event.shiftKey ? 0.1 : 0.02;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
      commit(fromNormalized(toNormalized(current) + coarse));
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
      commit(fromNormalized(toNormalized(current) - coarse));
    } else if (event.key === 'Home') {
      commit(spec.min);
    } else if (event.key === 'End') {
      commit(spec.max);
    } else {
      return;
    }
    event.preventDefault();
  });

  render();

  return {
    el,
    value: () => current,
    set(value, slam = false) {
      // Presets animate; ordinary programmatic updates snap, per the motion rule.
      if (slam) {
        el.classList.add('knob--slam');
        window.setTimeout(() => el.classList.remove('knob--slam'), 200);
      }
      commit(value, true);
    },
  };
}

export interface OptionSpec<T extends string> {
  label: string;
  options: readonly T[];
  value: T;
  labels?: Partial<Record<T, string>>;
  onChange: (value: T) => void;
}

export interface OptionHandle<T extends string> {
  el: HTMLElement;
  set(value: T): void;
}

export function createOptions<T extends string>(spec: OptionSpec<T>): OptionHandle<T> {
  const el = document.createElement('div');
  el.className = 'opts';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', spec.label);

  const label = document.createElement('span');
  label.className = 'opts__label';
  label.textContent = spec.label;

  const row = document.createElement('div');
  row.className = 'opts__row';

  const buttons = new Map<T, HTMLButtonElement>();
  let current = spec.value;

  const paint = () => {
    for (const [key, button] of buttons) {
      const on = key === current;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    }
  };

  for (const option of spec.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = spec.labels?.[option] ?? option;
    button.addEventListener('click', () => {
      current = option;
      paint();
      spec.onChange(option);
    });
    buttons.set(option, button);
    row.append(button);
  }

  el.append(label, row);
  paint();

  return {
    el,
    set(value) {
      current = value;
      paint();
    },
  };
}
