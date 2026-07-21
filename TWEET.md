# Tweet

## Main

```
built FREQYSYNTH — hum a melody, get a synth line.

YIN pitch tracking in a web worker turns your voice into notes. MONO GLIDE drives the synth off the raw pitch curve instead, so every scoop and wobble survives.

no upload, no account. all in the browser.

freqysynth-production.up.railway.app
```

## Shorter

```
hum into it → synth line out.

real pitch tracking (YIN, not FFT peak-picking, so it doesn't guess the wrong octave), 6 presets, WAV + MIDI export. runs entirely in your browser.

freqysynth-production.up.railway.app
```

## Thread opener, if you want to go longer

```
1/ built a thing: FREQYSYNTH. you hum, it hands you back a synth line.

freqysynth-production.up.railway.app
```
```
2/ the hard part isn't the synth, it's the pitch detection. a hum's 2nd harmonic is usually louder than its fundamental, so naive FFT peak-picking reports the wrong octave constantly.

YIN autocorrelation + a median filter over the cents contour fixes it.
```
```
3/ favourite feature: MONO GLIDE.

instead of snapping to discrete notes, it drives one voice straight off the continuous pitch curve. the scoops, the vibrato, the sliding between notes — all of it survives.

it stops sounding like a transcription and starts sounding like a performance.
```
```
4/ everything runs client-side. no upload, no account, no database — the server does nothing but hand you the files.

13KB of JS.
```
