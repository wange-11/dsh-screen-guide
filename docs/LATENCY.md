# Latency budget & measurements

Since 0.2.8 there is **no upfront plan**. Every screen state asks the configured vision model for one next step (or `done` / `blocked`) and the guide shows only that step. Planning latency is therefore part of **every** transition, not a one-time start cost. Since 0.2.9 the watcher first waits for the screen to stay quiet for `changeStableMs` (600 ms), so a page load cannot chain decisions. Since 0.2.10 a confident decision box skips the extra zoom call, and the decided hint appears while its anchor is still being located.

The former targets (first plan 1–2 s; OCR-only interface transition p50 ≤ 0.8 s, p90 ≤ 1.5 s) were measured for a design whose watch loop compared precomputed anchors without calling a model. They are withdrawn for the full live path. What still holds: the UI shows a thinking caption before the vision call, local work after the answer is short, and the numbers below are the local part only.

**0.2.10 speed changes (structural, not live-benchmarked).** After an OCR miss, a decision bbox with declared `anchor.confidence` ≥ 0.85 becomes the anchor directly: the zoomed `refine` model call is skipped. Lower or missing confidence still takes that call. After the decision, the hint caption (same hint, chip `第 N 步 · 找位置中`, no buttons yet) is shown before OCR / refinement / fallback finishes, so the readable instruction no longer waits for local grounding; `transitions[].hintMs` measures that time to first hint. The decision prompt also tells the model to think briefly and fill `anchor.confidence`; it is 2,098 chars versus 1,910 before, so no prompt-size saving is claimed. This release has no live-model timing run and claims no millisecond speedup: the model round-trip wins/loses by one call for confident boxes, and the hint feedback improves perceived latency on every decision.

## Live loop

```
task + screenshot ──▶ DECISION call (one step, up to 1400 tokens) ──▶ normalise
                              │  status step / done / blocked        │
                              ▼                                      ▼
                     ground the ONE step:                  finish with message
              OCR text → OCR miss + decision bbox (confidence ≥ 0.85: use) → lower-confidence 3× refine → vision fallback
                              │
                              ▼
                    cursor + caption (第 N 步, no total)

screen change ─▶ quiet for changeStableMs ─▶ settle ─▶ fresh screenshot + 1280 JPEG ─▶ DECISION call again
verified click ─▶ 380 ms ─▶ fresh screenshot ─▶ DECISION call (reason 'click')
下一步 / 重来 ─▶ fresh screenshot ─▶ DECISION call (append / replace current step)
```

No next-anchor comparison exists any more: a settled change always gets a fresh look. A burst of loading or animation motion does not enter this path: each threshold-crossing tick only updates `_lastMotionAt` (logging `change-pending` once), and one `change-stable` decision starts after 600 ms without another diff above threshold. Both layered windows also use `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, so the cursor’s own animation never appears in the fingerprint or the screenshot. `done` and `blocked` are also decisions, not a length check against a plan. The decision prompt carries the task, latest screenshot, up to six earlier prompt strings and a reason cue; it never asks for a step total.

## Measured local numbers

Environment: Windows 11, 2560×1600 physical @150% DPI (per-monitor-v2 aware), DSH desktop 0.3.0-rc.5, Windows OCR `zh-Hans-CN`, Node 24.21.0, `koffi` 3.5.1.

| Stage | Measurement | Notes |
|---|---|---|
| Helper cold start (`init`) | 149 ms | incl. DPI setup, DIBs, first capture |
| Screen capture (BitBlt virtual desktop 2560×1600) | 24–35 ms | `capture-frame` |
| Fingerprint diff (full BitBlt + 40×24 StretchBlt) | 27–46 ms | only when input was recent |
| Idle check (`GetLastInputInfo`) | 0.002 ms | idle > 2.5 s → diff skipped entirely |
| Foreground-crop OCR (2163×1353) | **115–137 ms** | common case: target inside the active window; the worker reads just the crop rows from the frame file |
| Full-screen OCR (2560×1600) | **160–193 ms** (warm) · 326–392 ms (incl. retry / cold) | when the target is outside the foreground crop |
| Anchor match (`findAnchor`, ~50 lines) | 1–3 ms | pure JS |
| Aurora GuideCursor render (304×304 at base 44; up to 558×558) | **p50 2.6 ms / frame at base 44** (avg 2.7, p90 3.2; 120 frames); radius sweep: 60 → 4.5 ms, 80 → 7.0 ms, 96 → 9.3 ms | 30 fps timer; fitted arrays cached per radius |
| Caption compose | **~45 ms cold** (first shadow build), **10–16 ms** new step, **~0.1 ms** cached | shadow cached per geometry (≤4), frames (≤24), GDI glyph masks cached |
| JPEG encode 1280×800 q72 | 90–100 ms | every live decision and fallback; a boxed answer adds an adaptive 360–960×240–600 crop at 2× or 3× for the refine pass |
| **Local remainder after a live decision**, OCR path | **p50 222 ms · p90 252 ms** (3 transitions: 222 / 252 / 213 ms; 0.2.0-era `dev-demo`, **stub decision = 0 ms**) | does NOT include the vision answer; the real 0.2.8 path adds the decision call plus JPEG encode before grounding |
| **A live next-step decision** | **model dependent** | one vision call per screen state: image upload, prefill, decode; depends on route/model, load and `reasoningEffort` (default `low`). No fixed guarantee is claimed |
| Decision bbox refine | one extra vision call | only if the step has a valid bbox, OCR did not ground its text, and declared confidence is below 0.85 |
| High-confidence decision bbox | **no extra call** | after an OCR miss, `anchor.confidence` ≥ 0.85 uses the bbox directly (0.2.10) |
| Vision fallback | one extra vision call + optional refine | only when OCR text and the decision bbox both produced no anchor and `fallbackToVision` is on |

> Honest caveat: all end-to-end transition figures from 0.2.0 used a stub planner (0 ms). The new unit tests also use stub decisions. Those numbers describe the local pipeline, not a real round-trip. A live timing is one decision call + JPEG encode + local grounding above; the immediate thinking caption is the UI's feedback while the call is in flight.

## Where the local remainder goes (typical, target inside the active window, after the answer is known)

| Step | Time |
|---|---|
| Capture frame for a change / click | ~30 ms (settleMs 120 ms and JPEG encode are paid before the call) |
| OCR foreground crop | ~130 ms |
| Anchor match | ~2 ms |
| Caption compose (new step) + cursor first frame | ~18 ms (15.8 + 2.6) |
| Baseline reset after drawing | ~30 ms, off the critical path |

Before the local remainder, a screen change also pays the 140 ms watch interval on average, 120 ms settle, capture (~30 ms) and the 1280-wide JPEG encode (90–100 ms); then the decision call itself. The caption says “看到新界面，正在想下一步” before that call. The cursor is presented before the baseline reset.

## Optimizations for the local half

1. **One small question each time** — no 3–8 step upfront plan. Each decision sees the latest screenshot, the task, the current app/foreground and at most six earlier prompts; the reply is one step (`status: step|done|blocked`), capped at 1,400 tokens. A retry replaces the current history item instead of growing it.
2. **Ground locally after the answer** — a literal on-screen control text becomes coordinates with two-stage OCR and `findAnchor` in 1–3 ms; a decision `bbox` is a spatial prior that keeps OCR candidates near the named text. If OCR misses, a bbox with declared confidence ≥ 0.85 becomes the anchor directly. A lower-confidence bbox is only a candidate: a 2–3× zoomed re-check on an adaptive 360–960×240–600 crop must re-box it. A failed or unverified box is discarded (never shown), and the separate full-frame vision fallback runs if enabled. (Degraded-confidence check: confidence is the model's own estimate, not a calibrated guarantee.)
3. **Two-stage OCR** — crop to the foreground window first (≈130 ms, less clutter); full frame only when the crop yields nothing.
4. **Idle fast path + probe** — `GetLastInputInfo`: after `idleSkipMs` (2.5 s) most ticks skip the full capture/diff, but one real `capture-diff` still runs every `idleProbeMs` (1.5 s) so input-free window changes are found.
5. **Self-overlay immunity** — both overlay windows use `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` so GDI captures do not see the cursor or caption. After an update the helper also re-baselines `capture-diff` (`reset:true`), changes are ignored for `suppressMs` (320 ms), and `_mutating` keeps ticks from racing an overlay update.
6. **Precomputation** — cursor fields, conic-angle table and masks are built once per fitted radius; caption frames, shadow and glyph masks are cached.
7. **Warm-up** — helper `init` starts the Python OCR worker, avoiding the first ~0.8–1.5 s import cost.
8. **Cheap sensing** — 40×24 HALFTONE fingerprint (mean luminance delta), threshold 0.006. It is above idle noise (0.0002–0.0004) and below a small popup's delta (0.011–0.016); at 0.02 such popups were missed.
9. **Early feedback** — immediate caption for `start` ('正在看屏幕，想下一步'), after a change settles and the new frame is captured ('看到新界面，正在想下一步'), before a verify call ('看到你点了，正在看下一步') and before next/retry calls. After a step is decided, its hint is shown immediately with chip `第 N 步 · 找位置中` while local grounding (including any refine/fallback call) runs; the normal card replaces it when the anchor is ready.

## Reproduce

```bash
npm run setup:ocr                 # once: private venv with winrt OCR bindings
node scripts/dev-demo.mjs         # real screen, live OCR anchors, stub decision (0 ms)
node scripts/smoke-helper.mjs     # helper protocol + timings (capture / OCR / JPEG)
```

`dev-demo.mjs` prints a `latency` block with `transitions[].thinkMs` (0 in the stub), `stepsOffered`, `thinkCount`, `thinkMs`/`thinkTotalMs` and p50/p90. It also captures demo-step1 / step2 / paused / done screenshots. It validates that the first step is grounded and that next / retry / pause / resume / stop work; it is not a benchmark of a real model.

## Tuning knobs

| Setting | Effect |
|---|---|
| `watchIntervalMs` (140) | lower → faster change detection, more CPU while active |
| `settleMs` (120) | lower → faster, but may capture mid-animation (retry uses `retrySettleMs` 220) |
| `changeStableMs` (600) | motion must be quiet this long before one screen-change decision; a page load resets the wait instead of triggering a call per tick (0–5000, tests use 0) |
| `changeThreshold` (0.006) | lower → catches smaller changes (checkbox tick, popup), more false positives |
| `idleSkipMs` (2500) | higher → more idle skipping; lower → catches animation-driven changes sooner |
| `idleProbeMs` (1500) | maximal delay before an input-free screen change is noticed |
| `suppressMs` (320) | window after own overlay updates during which changes are absorbed |
| `reasoningEffort` (`low`) | per-decision reasoning cost vs quality; the biggest model-side lever |
| `thinkTimeoutMs` (45000) | cap for one next-step decision (5000–180000); shorter fails faster to the retry card |
| `visionTimeoutMs` (30000) | cap for the extra locator/refine calls |
| `provider` / `model` | choose a fast image-capable model to reduce the decision round-trip |
| JPEG 1280 q72 | fixed on the decision path; a 1024-wide image would save ~30 ms but was not used here |
