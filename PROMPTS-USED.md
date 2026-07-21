# Prompts used to build FREQYSYNTH

Two kinds of prompt were involved: the short conversational ones you typed, and the
long spec that was generated from the first one and then used as the build brief.

---

## 1. Your conversational prompts, in order

```
Lets write a prompt for a frequency generator that lets converts users vocal hums
into synths, the idea is to record something and its converted into a synth line,
theme brutalism white on black.
```

```
and I want it to be on railway
```

```
build it
```

```
lets write a short tweet readme and fix any bugs
```

```
ok i want to get all my prompts I use to make this and where is the tweet?
```

That's it. Five messages.

---

## 2. The generated build spec

The first two messages produced `PROMPT.md`, which is the actual brief the app was
built from. It's the reusable artifact — it carries the technical decisions that
made the thing work rather than just the intent.

The parts of it that did the heavy lifting, if you reuse this pattern:

- **Naming the algorithm, not the goal.** "Use YIN autocorrelation, not FFT
  peak-picking" is what stopped the octave errors. "Detect the pitch" would not have.
- **Specifying the failure mode to avoid.** Median-filtering the cents contour,
  aperiodicity gating, sustained-deviation segmentation — each was written as a
  guard against a specific way hum-to-synth breaks.
- **Making the aesthetic concrete.** "Square knobs with a hard indicator line,"
  "blink not fade," "full-invert active states." The word "brutalist" alone reliably
  produces rounded dark-mode with a big font.
- **Naming the platform gotchas up front.** Binding `process.env.PORT` on `0.0.0.0`,
  the `/health` path, and the HTTPS requirement for `getUserMedia`. These are the
  things that turn a working local build into a failed deploy.

See `PROMPT.md` for the full text.

---

## 3. What the prompt did not cover

Worth knowing for next time — these came up during the build and were decided
without a prompt:

- Double-click to delete notes instead of the specified single-click (a single click
  is indistinguishable from the start of a drag).
- Noise floor estimated from a percentile of the whole take rather than only the
  first 200ms (people start humming immediately).
- Releasing the mic between takes, debouncing session persistence, and persisting
  piano-roll edits separately from raw notes — all bug fixes found by testing, not
  specified anywhere.
