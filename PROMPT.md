# Build Prompt — HUM→SYNTH

Build a web app called **FREQYSYNTH** that records a user humming into their microphone, extracts the pitch contour, and re-synthesizes it as a synth line they can play back, tweak, and export.

## Core loop

1. User hits RECORD. Mic captures audio (`getUserMedia`, mono, 44.1kHz).
2. User hums a melody. Live waveform + detected pitch readout renders while recording.
3. User hits STOP. The raw buffer is analyzed into a note sequence.
4. The sequence plays back immediately through a synth engine — not the recording, the synthesized version.
5. User tweaks synth params and re-hears the same melody instantly. No re-recording needed.

## Pitch extraction (the hard part — get this right)

Do the analysis client-side in a Web Worker so the UI never blocks.

- Frame the signal: 2048-sample windows, 75% overlap (512-sample hop).
- Per frame run **YIN** (or MPM/McLeod) autocorrelation for f0. Do NOT use naive FFT peak-picking — it octave-errors badly on voice.
- Reject frames where the YIN aperiodicity threshold is above ~0.15, or RMS is below a noise-floor gate calibrated from the first 200ms of silence.
- Convert f0 → MIDI cents: `69 + 12*log2(f/440)`.
- Median-filter the cents contour over 5 frames to kill octave jumps and glottal noise.
- Segment into notes: a new note starts on a sustained (>60ms) deviation of >70 cents, or after a gate-closed gap of >80ms.
- Each note = `{ startTime, duration, midiNote, velocity }`. Velocity from frame RMS mapped to 0–127.
- Quantize as a **toggleable post-step**, not baked in: snap to grid (off / 1/16 / 1/8 / 1/4) and snap to scale (off / chromatic / major / minor / pentatonic / a user-set root). Always keep the raw contour so quantization is non-destructive and re-runnable.

## Synth engine

Web Audio API, hand-built — no Tone.js unless it saves real time, and if you use it, keep the engine behind your own thin interface.

Per voice: 2 oscillators (detunable, independent waveform: saw / square / triangle / sine / pulse) → mixer → state-variable filter → VCA. ADSR on both amp and filter. Polyphonic voice pool with proper voice-stealing (steal oldest, release-ramp to avoid clicks).

Global controls:
- OSC: waveform ×2, detune (cents), osc mix, sub-oscillator level
- FILTER: cutoff, resonance, envelope amount, type (LP/HP/BP), keytracking
- ENV: attack, decay, sustain, release (amp + filter, separate)
- LFO: rate, depth, destination (pitch / cutoff / amp)
- FX: drive, delay (time/feedback/mix, with tempo-sync toggle), reverb (convolution w/ generated impulse), stereo width
- MASTER: gain, plus a limiter so nothing clips

Ship **6 presets**: `BASS`, `LEAD`, `PAD`, `PLUCK`, `ACID`, `DRONE`. Clicking one visibly slams all knobs to new positions — animate the transition over ~150ms.

Also: **glide mode** — instead of discrete notes, drive one voice with the raw continuous pitch contour via `setValueCurveAtTime`. This is the killer feature; make it a prominent toggle labeled `MONO GLIDE`.

## Transport & output

- Playback with loop toggle, tempo (BPM) control, and an octave shift (−2..+2).
- Piano-roll view of the extracted notes. Notes are **editable**: drag vertically to repitch, drag edges to resize, click to delete. Edits update playback live.
- Export: `.wav` (render offline via `OfflineAudioContext` — do not screen-record the live context) and `.mid` (write the MIDI bytes yourself, it's ~100 lines).
- Sessions persist in `localStorage` so a refresh doesn't lose work.

## Design — BRUTALIST, WHITE ON BLACK

Non-negotiable aesthetic. This should look like industrial control software, not a consumer music app.

- Palette: `#000` background, `#fff` foreground. That's it. One accent — `#fff` inverted blocks for active states. No gradients, no shadows, no rounded corners, no glassmorphism, no purple.
- Type: a single monospace family throughout. Everything in `UPPERCASE`. Wide letter-spacing on labels (`0.1em`). Big, heavy, unapologetic numerals for values.
- Borders: `1px solid #fff` everywhere. Panels are hard-edged rectangles butted directly against each other — visible structural grid, no gaps, no padding-as-decoration.
- Controls: knobs are **squares** with a single hard indicator line, not circles with glows. Sliders are rectangles that fill. Buttons are bordered blocks that fully invert (black text on white) when active.
- Every parameter shows its raw numeric value in mono text at all times. Nothing hidden behind hover.
- Layout: dense, grid-locked, information-heavy. Deliberately unfriendly-looking, actually very usable. Think a mixing console schematic.
- Motion: instant or none. State changes snap. The only animation allowed is the preset knob-slam and the live waveform.
- Waveform/spectrum/piano-roll: white strokes on black, 1px, no anti-aliasing softness, no fills except solid white blocks for note rectangles.
- RECORD button is the largest element on screen. While armed it blinks — a hard on/off blink at 1Hz, not a fade.
- Responsive down to mobile: panels stack, grid never breaks, controls stay finger-sized.

## Stack & deployment — RAILWAY

- **Vite + TypeScript**, vanilla or React (React is fine; keep audio state out of React state — use refs and an imperative engine class, re-rendering must never touch the audio graph).
- Thin **Node + Express** server that serves the built `dist/` as static files and has a `GET /health` returning 200.
- Server MUST bind `process.env.PORT` and host `0.0.0.0` — Railway injects PORT and health checks fail otherwise.
- `package.json`: `"build": "vite build"`, `"start": "node server.js"`, and pin `"engines": { "node": ">=20" }`.
- `railway.json` with `"healthcheckPath": "/health"` and restart policy `ON_FAILURE`.
- Nixpacks handles it — no Dockerfile needed unless the build needs system deps.
- Deploy with `railway up` (or link a repo). Mic access requires HTTPS — Railway's generated domain provides this, so `getUserMedia` works out of the box. Do not test mic features over plain HTTP on a LAN IP; use `localhost` or the Railway URL.
- Add a `.railwayignore` for `node_modules` and local audio scratch files.

## Constraints

- All audio processing is client-side. The server does nothing but serve files — no uploads, no accounts, no database.
- Must work in Safari (prefix/unlock `AudioContext` on first user gesture — Safari suspends it otherwise).
- First meaningful paint under 1s; total JS under 200KB gzipped.
- Handle mic-permission-denied with an explicit on-screen state, not a silent failure.

## Deliverable

Working app, deployed to Railway, URL returned. Include a short README with local dev steps and the deploy command.
