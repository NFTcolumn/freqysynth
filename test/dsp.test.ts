/**
 * Synthetic-hum tests for the analysis chain.
 *
 * The test signal is deliberately harmonic-rich with a weak fundamental, because that
 * is the shape of an actual hum and the exact case where FFT peak-picking reports the
 * wrong octave. Vibrato and rests are included for the same reason: they are what
 * shatters a naive segmenter into note confetti.
 */
import { analyze } from '../src/dsp/analyze';
import { quantize } from '../src/dsp/notes';
import { midiToHz } from '../src/dsp/yin';
import type { Note } from '../src/dsp/types';

const SAMPLE_RATE = 44100;

let failures = 0;
let passes = 0;

function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    passes++;
    console.log(`  PASS  ${label}`);
  } else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

interface Segment {
  midi: number;
  duration: number;
  silent?: boolean;
}

/** Voice-like tone: quiet fundamental, strong 2nd/3rd harmonics, gentle vibrato. */
function renderHum(segments: Segment[], vibratoCents = 25): Float32Array {
  const total = segments.reduce((sum, s) => sum + s.duration, 0);
  const samples = new Float32Array(Math.ceil(total * SAMPLE_RATE));
  const harmonics = [0.35, 1.0, 0.7, 0.45, 0.25, 0.12];

  let offset = 0;
  for (const segment of segments) {
    const length = Math.floor(segment.duration * SAMPLE_RATE);
    if (segment.silent) {
      for (let i = 0; i < length; i++) samples[offset + i] = (Math.random() * 2 - 1) * 0.0006;
      offset += length;
      continue;
    }

    const base = midiToHz(segment.midi);
    let phase = 0;
    for (let i = 0; i < length; i++) {
      const t = i / SAMPLE_RATE;
      const vibrato = Math.pow(2, (vibratoCents / 1200) * Math.sin(2 * Math.PI * 5.5 * t));
      const freq = base * vibrato;
      phase += (2 * Math.PI * freq) / SAMPLE_RATE;

      let value = 0;
      for (let h = 0; h < harmonics.length; h++) value += harmonics[h] * Math.sin(phase * (h + 1));

      // Short fades so segment joins do not read as transients.
      const fade = Math.min(1, i / 400, (length - i) / 400);
      samples[offset + i] = value * 0.12 * fade + (Math.random() * 2 - 1) * 0.0015;
    }
    offset += length;
  }
  return samples;
}

function nearest(notes: Note[], time: number): Note | undefined {
  return notes.find((n) => time >= n.start - 0.05 && time <= n.start + n.duration + 0.05);
}

/* ---------------------------------------------------------------- tests */

console.log('\nANALYSIS CHAIN\n');

// 1. Octave correctness on a weak-fundamental tone.
{
  const samples = renderHum([{ midi: 57, duration: 1.2 }], 0); // A3 = 220Hz
  const result = analyze(samples, SAMPLE_RATE);
  const voiced = result.contour.filter((f) => !Number.isNaN(f.midi));
  const median = voiced.map((f) => f.midi).sort((a, b) => a - b)[Math.floor(voiced.length / 2)];
  check('steady A3 detects as A3, not an octave up', Math.abs(median - 57) < 0.5, `got midi ${median?.toFixed(2)}`);
  check('steady tone yields one note', result.notes.length === 1, `got ${result.notes.length}`);
}

// 2. Vibrato must not fragment a held note.
{
  const samples = renderHum([{ midi: 60, duration: 1.5 }], 45);
  const result = analyze(samples, SAMPLE_RATE);
  check('45-cent vibrato stays one note', result.notes.length === 1, `got ${result.notes.length}`);
}

// 3. A real melody with rests.
{
  const melody: Segment[] = [
    { midi: 60, duration: 0.45 },
    { midi: 0, duration: 0.2, silent: true },
    { midi: 64, duration: 0.45 },
    { midi: 67, duration: 0.45 },
    { midi: 0, duration: 0.2, silent: true },
    { midi: 62, duration: 0.5 },
  ];
  const samples = renderHum(melody);
  const result = analyze(samples, SAMPLE_RATE);

  check('melody yields 4 notes', result.notes.length === 4, `got ${result.notes.length}: ${result.notes.map((n) => Math.round(n.midi)).join(',')}`);

  const expected = [
    { time: 0.2, midi: 60 },
    { time: 0.85, midi: 64 },
    { time: 1.3, midi: 67 },
    { time: 1.95, midi: 62 },
  ];
  for (const target of expected) {
    const note = nearest(result.notes, target.time);
    check(
      `pitch at ${target.time}s is midi ${target.midi}`,
      !!note && Math.abs(Math.round(note.midi) - target.midi) <= 0,
      note ? `got ${Math.round(note.midi)}` : 'no note found'
    );
  }

  check('rests are unvoiced in the contour', result.contour.some((f) => Number.isNaN(f.midi)));
  check('velocities land in a usable range', result.notes.every((n) => n.velocity > 20 && n.velocity <= 127),
    result.notes.map((n) => n.velocity).join(','));
}

// 4. Wide range — low and high hums.
{
  for (const midi of [45, 52, 69, 81]) {
    const samples = renderHum([{ midi, duration: 0.9 }], 0);
    const result = analyze(samples, SAMPLE_RATE);
    const detected = result.notes[0];
    check(`midi ${midi} round-trips`, !!detected && Math.abs(Math.round(detected.midi) - midi) === 0,
      detected ? `got ${Math.round(detected.midi)}` : 'no note');
  }
}

// 5. Silence must not invent notes.
{
  const samples = new Float32Array(SAMPLE_RATE);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * 0.0008;
  const result = analyze(samples, SAMPLE_RATE);
  check('silence yields no notes', result.notes.length === 0, `got ${result.notes.length}`);
}

console.log('\nQUANTIZE\n');

// 6. Scale snapping.
{
  const raw: Note[] = [
    { id: 'a', start: 0, duration: 0.5, midi: 61.4, velocity: 100 },
    { id: 'b', start: 0.52, duration: 0.5, midi: 66.6, velocity: 100 },
  ];
  const snapped = quantize(raw, { grid: 'off', scale: 'major', root: 0, bpm: 120 });
  const inCMajor = [0, 2, 4, 5, 7, 9, 11];
  check('major snapping lands on scale tones',
    snapped.every((n) => inCMajor.includes(((n.midi % 12) + 12) % 12)),
    snapped.map((n) => n.midi).join(','));
}

// 7. Grid snapping.
{
  const raw: Note[] = [{ id: 'a', start: 0.27, duration: 0.4, midi: 60, velocity: 100 }];
  const snapped = quantize(raw, { grid: '1/8', scale: 'off', root: 0, bpm: 120 });
  check('1/8 at 120bpm snaps to a 0.25s grid', Math.abs(snapped[0].start - 0.25) < 1e-6, `got ${snapped[0].start}`);
}

// 8. Quantization is non-destructive.
{
  const raw: Note[] = [{ id: 'a', start: 0.27, duration: 0.4, midi: 61.4, velocity: 100 }];
  quantize(raw, { grid: '1/16', scale: 'minor', root: 0, bpm: 90 });
  quantize(raw, { grid: '1/4', scale: 'pentatonic', root: 5, bpm: 140 });
  check('raw notes survive repeated quantization', raw[0].start === 0.27 && raw[0].midi === 61.4);
}

console.log(`\n${passes} passed, ${failures} failed\n`);
process.exit(failures > 0 ? 1 : 0);
