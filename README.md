# FREQYSYNTH

Hum a melody into your mic. It comes back as a synth line.

**Live:** https://freqysynth-production.up.railway.app

All audio processing is client-side. The server only serves static files — nothing is uploaded, there are no accounts and no database.

## How it works

1. **Capture** — `getUserMedia` at the device sample rate, mono. Echo cancellation, noise suppression and AGC are all explicitly disabled: they are tuned for speech intelligibility and actively fight pitch tracking.
2. **Analyse** (Web Worker, `src/dsp/`) — 2048-sample frames, 512 hop (75% overlap). Per frame:
   - **YIN** autocorrelation for f0, not FFT peak-picking. A hum's second harmonic is usually louder than its fundamental, so peak-picking reports the wrong octave constantly.
   - Frames below an adaptive noise floor, or with YIN aperiodicity above 0.15, are marked unvoiced.
   - The cents contour is median-filtered (radius 2) to kill single-frame octave jumps.
   - Notes are segmented on a >70-cent deviation sustained past 60ms, or a gate-closed gap past 80ms.
3. **Quantise** — grid (off / 1/16 / 1/8 / 1/4) and scale (off / chromatic / major / minor / pentatonic) snapping, always re-derived from the raw contour so it is non-destructive.
4. **Synthesise** — hand-built Web Audio graph: 2 oscillators + sub → biquad filter → VCA, per-voice ADSR on amp and filter, global LFO, drive / delay / convolution reverb / mid-side width, limiter.

### MONO GLIDE

The feature worth trying first. Instead of playing discrete quantised notes, it drives a single voice from the raw continuous pitch contour via `setValueCurveAtTime`. Scoops, slides and vibrato from the original hum survive intact — this is what makes it sound like a performance rather than a MIDI transcription.

Unvoiced gaps hold the last pitch rather than dropping to 0Hz (a 0Hz oscillator is a DC thump, not a rest); silence is carried by the gate curve instead.

## Controls

- **RECORD** / `R` — arm and capture. Blinks while recording.
- **Space** — play / stop.
- **Knobs** — drag vertically, hold `Shift` for fine trim, double-click to reset. Arrow keys work when focused.
- **Piano roll** — drag a note body to repitch and move, drag its right edge to resize, double-click to delete.
  Deletion is on double-click rather than single-click: a single click is indistinguishable from the start of a drag, and losing a note on every aborted drag is worse than an extra click.
- **Export** — WAV (rendered through `OfflineAudioContext`, the same graph as live playback) and MIDI (Standard MIDI File, type 0).

Sessions persist to `localStorage`, so a refresh keeps your take and patch.

## Local development

```bash
npm install
npm run dev      # http://localhost:5173
npm run test     # DSP test suite — synthetic hums through the real analysis chain
npm run build    # typecheck + production bundle
npm start        # serve dist/ on PORT (default 3000)
```

Microphone capture requires a secure context. `localhost` and the Railway domain both qualify — testing over a plain-HTTP LAN IP will fail silently at `getUserMedia`.

## Deploy

```bash
railway up
```

`railway.json` pins the Nixpacks builder, `/health` as the healthcheck path, and `ON_FAILURE` restarts. `server.js` binds `process.env.PORT` on `0.0.0.0`, which Railway requires or the healthcheck never resolves.

## Verification status

The DSP chain is covered by `npm run test` — 18 assertions driving synthetic harmonic-rich hums (weak fundamental, vibrato, rests) through the real analysis code. It resolves pitch exactly across MIDI 45–81, holds 45-cent vibrato as a single note, and returns no notes for silence.

The deployed build was verified end-to-end in a browser: worker analysis, playback transport, preset recall, and both exporters (WAV decodes back to valid stereo 44.1kHz audio; MIDI has a valid `MThd`/`MTrk` structure).

**Not yet verified with a real microphone.** Every test so far has injected synthetic audio, because the test environment has no mic. Real voice will be noisier and less periodic than the synthetic signal — if pitch tracking proves twitchy in practice, the knobs to turn are `APERIODICITY_MAX` in `src/dsp/analyze.ts` and the segmentation thresholds in `segment()` in `src/dsp/notes.ts`.

## Known items

- The filter is a `BiquadFilterNode`, not a true state-variable filter. An SVF would need an `AudioWorklet`; the biquad covers LP/HP/BP and self-oscillates convincingly enough at high Q.
- BPM only affects grid quantisation. With `GRID` set to `OFF` it does nothing to playback, since notes keep their real-time positions.
