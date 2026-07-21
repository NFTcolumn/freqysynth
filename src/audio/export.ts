import type { Note, ContourFrame } from '../dsp/types';
import type { Patch } from './patch';
import { SynthGraph } from './engine';
import { buildGlideCurves } from './glide';
import { DrumMachine, DRUM_VOICES, patternHasSteps, type Pattern } from './drums';

/**
 * Render offline through the same SynthGraph the live path uses. Deliberately not a
 * MediaRecorder capture of the live context: that would bake in the limiter's
 * real-time behaviour, any dropouts, and the user's output device sample rate.
 */
export interface RenderInput {
  notes: Note[];
  contour: ContourFrame[];
  patch: Patch;
  peak: number;
  patterns: Pattern[];
  song: number[];
  songMode: boolean;
  activePattern: number;
  bpm: number;
  drumLevel: number;
  /** Whole passes to render. A single pattern is more useful as a repeating loop. */
  repeats?: number;
}

export async function renderWav(input: RenderInput, sampleRate = 44100): Promise<Blob> {
  const { notes, contour, patch, peak, patterns, song, songMode, activePattern, bpm, drumLevel } = input;

  const tail = Math.max(patch.ampRelease, patch.delayTime * 3, 2);
  const stepDuration = 60 / bpm / 4;

  // Mirrors Sequencer.buildChain so the file matches what the transport played.
  const order = songMode ? song.filter((i) => i >= 0 && i < patterns.length) : [activePattern];
  const chain = order.map((patternIndex) => ({ patternIndex, length: patterns[patternIndex]?.length ?? 16 }));
  const chainLength = chain.reduce((sum, e) => sum + e.length * stepDuration, 0);
  const hasDrums = chain.some((e) => patterns[e.patternIndex] && patternHasSteps(patterns[e.patternIndex]));

  const melodyEnd = patch.glide
    ? (contour.length ? contour[contour.length - 1].time : 0)
    : notes.reduce((max, n) => Math.max(max, n.start + n.duration), 0);

  const passLength = hasDrums && chainLength > 0
    ? Math.max(chainLength, Math.ceil(Math.max(melodyEnd, 0.05) / chainLength) * chainLength)
    : Math.max(0.2, melodyEnd + 0.05);

  // A whole arrangement is already long enough; only short loops get doubled.
  const repeats = Math.max(1, input.repeats ?? (songMode ? 1 : 2));
  const duration = Math.max(0.5, passLength * repeats + tail);

  const ctx = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
  const graph = new SynthGraph(ctx, patch, ctx.destination);
  const drums = new DrumMachine(ctx, graph.drumBus);
  drums.setLevel(drumLevel);

  for (let pass = 0; pass < repeats; pass++) {
    const at = pass * passLength;

    if (patch.glide) {
      const curves = buildGlideCurves(contour, patch.octave, peak);
      if (curves) graph.glideVoice(at, curves.pitch, curves.gate, curves.duration);
    } else {
      for (const note of notes) {
        const voice = graph.noteOn(at + note.start, note.midi, note.velocity);
        voice.stop(at + note.start + note.duration, patch.ampRelease);
      }
    }

    if (chainLength <= 0) continue;
    const cycles = Math.max(1, Math.round(passLength / chainLength));
    for (let cycle = 0; cycle < cycles; cycle++) {
      let offset = at + cycle * chainLength;
      for (const entry of chain) {
        const pattern = patterns[entry.patternIndex];
        if (pattern) {
          for (const voice of DRUM_VOICES) {
            for (let step = 0; step < entry.length; step++) {
              if (pattern.lanes[voice][step]) drums.trigger(voice, offset + step * stepDuration);
            }
          }
        }
        offset += entry.length * stepDuration;
      }
    }
  }

  const rendered = await ctx.startRendering();
  return encodeWav(rendered);
}

function encodeWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const bytesPerSample = 2;
  const dataSize = frames * channels * bytesPerSample;
  const view = new DataView(new ArrayBuffer(44 + dataSize));

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = Math.max(-1, Math.min(1, data[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([view.buffer], { type: 'audio/wav' });
}

const TICKS_PER_BEAT = 480;

/** Standard MIDI File type 0. Hand-written — the format is small and a dep is not worth it. */
export function encodeMidi(notes: Note[], bpm: number, octave: number): Blob {
  const events: { tick: number; bytes: number[] }[] = [];
  const secondsToTicks = (seconds: number) => Math.round((seconds / (60 / bpm)) * TICKS_PER_BEAT);

  for (const note of notes) {
    const pitch = Math.max(0, Math.min(127, Math.round(note.midi) + octave * 12));
    const velocity = Math.max(1, Math.min(127, note.velocity));
    const start = secondsToTicks(note.start);
    const end = Math.max(start + 1, secondsToTicks(note.start + note.duration));
    events.push({ tick: start, bytes: [0x90, pitch, velocity] });
    events.push({ tick: end, bytes: [0x80, pitch, 0] });
  }

  // Note-offs must precede note-ons at an identical tick or repeated pitches cut
  // each other short in DAWs that key voices by pitch number.
  events.sort((a, b) => a.tick - b.tick || (a.bytes[0] & 0xf0) - (b.bytes[0] & 0xf0));

  const track: number[] = [];
  const microsPerBeat = Math.round(60_000_000 / bpm);
  track.push(0x00, 0xff, 0x51, 0x03, (microsPerBeat >> 16) & 0xff, (microsPerBeat >> 8) & 0xff, microsPerBeat & 0xff);

  let previousTick = 0;
  for (const event of events) {
    track.push(...variableLength(event.tick - previousTick), ...event.bytes);
    previousTick = event.tick;
  }
  track.push(0x00, 0xff, 0x2f, 0x00); // end of track

  const header = [
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6,
    0, 0, // format 0
    0, 1, // one track
    (TICKS_PER_BEAT >> 8) & 0xff, TICKS_PER_BEAT & 0xff,
  ];
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b,
    (track.length >> 24) & 0xff, (track.length >> 16) & 0xff, (track.length >> 8) & 0xff, track.length & 0xff,
  ];

  return new Blob([new Uint8Array([...header, ...trackHeader, ...track])], { type: 'audio/midi' });
}

function variableLength(value: number): number[] {
  let v = Math.max(0, value);
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
