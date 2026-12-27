# Latency budget & measurements

Goal (agreed): **the guide appears within 1 second after the interface changes**.

- First plan: 1–2 s with the caption showing "正在思考步骤…" immediately.
- Interface transitions: **p50 ≤ 0.8 s, p90 ≤ 1.5 s**.
- Vision fallback only when the anchor cannot be matched locally: 1.5–2.5 s, with an instant "看到新界面，正在识别…" caption. If the first fallback answer is boxed, one 3× zoomed re-check runs before the cursor is shown — an extra model call on that path only.

## Why not "ask the vision model on every frame"

A single vision call round-trip is typically 1.5–3 s (upload + prefill + decode), which is 2–3× the whole budget and cannot be improved by prompt tweaks alone. The design therefore moves the model **out of the transition path**:

```
            ┌──────────────── once per task ────────────────┐
task + ───▶ │ vision model → plan: steps with text anchors │
screenshot  └───────────────────────────────────────────────┘
                               │ anchors (strings visible on screen)
interface ──▶ capture diff ──▶ OCR (crop → full) ──▶ anchor match ──▶ cursor + caption
 change       ~30 ms           ~130 / ~250 ms         1–3 ms           ~15–25 ms
                               │ miss
                               └──▶ vision fallback (1.5–2.5 s) + immediate "识别中" caption
```

## Measured numbers

Environment: Windows 11, 2560×1600 physical @150% DPI (per-monitor-v2 aware), DSH desktop 0.3.0-rc.5, Windows OCR `zh-Hans-CN`, Node 24.21.0, `koffi` 3.5.1.

| Stage | Measurement | Notes |
|---|---|---|
| Helper cold start (`init`) | 149 ms | incl. DPI setup, DIBs, first capture |
| Screen capture (BitBlt virtual desktop 2560×1600) | 24–35 ms | `capture-frame` |
| Fingerprint diff (full BitBlt + 40×24 StretchBlt) | 27–46 ms | only when input was recent |
| Idle check (`GetLastInputInfo`) | 0.002 ms | idle > 2.5 s → diff skipped entirely |
| Foreground-crop OCR (2163×1353) | **115–137 ms** | common case: target inside the active window; the worker reads just the crop rows from the frame file (no Node-side copy / temp file) |
| Full-screen OCR (2560×1600) | **160–193 ms** (warm) · 326–392 ms (incl. retry / cold) | when the target is outside the foreground crop |
| Anchor match (`findAnchor`, ~50 lines) | 1–3 ms | pure JS |
| Aurora GuideCursor render (304×304 at base 44; up to 558×558) | **p50 2.6 ms / frame at base 44** (avg 2.7, p90 3.2; 120 frames); local radius sweep: 60 → 4.5 ms, 80 → 7.0 ms, 96 → 9.3 ms | 30 fps timer, precomputed distance field, conic-angle table + SDF masks; arrays are recomputed per fitted radius (capped 96) |
| Caption compose | **~45 ms cold** (first shadow build), **10–16 ms** new step, **~0.1 ms** cached | shadow cached per geometry (≤4), frames (≤24), GDI text masks cached |
| JPEG encode 1280×800 q72 | 90–100 ms | planner / fallback; a boxed fallback adds a 360×240 crop at 3× for the refine pass |
| **Interface transition, OCR path** | **p50 222 ms · p90 252 ms** (3 transitions: 222 / 252 / 213 ms; latest `scripts/dev-demo.mjs` run, 0.2.0) | anchors outside the foreground window → full OCR each time; prior 0.1.0 runs ranged p50 144–333 ms |
| Interface transition, crop-OCR path (target inside active window) | ≈ capture 30 + crop OCR 130 + match 2 + draw ~18 (caption 15.8 + cursor 2.6) ≈ **180 ms** (expected from component measurements) | not separately measured end-to-end in the dry run |
| Vision fallback transition | model dependent (target 1.5–2.5 s) + ~0.2 s local; a boxed answer adds a second 3× zoomed refine call | measured only with a stub model in tests |

> Honest caveat: the dry run uses a stub planner (0 ms), so **planner latency is not included** in the numbers above. Planner latency equals one vision call with `reasoningEffort: low` on the user's configured model; the caption shows "正在思考步骤…" immediately so the UI reacts within ~150 ms of `start()` regardless.

## Where the budget goes (typical transition, target inside active window)

| Step | Time | Cumulative |
|---|---|---|
| Watch tick notices the change (avg half of 140 ms interval) | ~70 ms | 70 ms |
| Settle wait (`settleMs`) | 120 ms | 190 ms |
| Capture frame (raw BGRA) | ~30 ms | 220 ms |
| OCR foreground crop | ~130 ms | 350 ms |
| Anchor match | ~2 ms | 352 ms |
| Caption compose (new step) + cursor first frame | ~18 ms (15.8 + 2.6) | ~370 ms |
| Baseline reset after drawing | ~30 ms | (off the critical path, runs after the cursor is visible) |

The cursor is presented **before** the baseline reset, so the user sees it at ~0.37 s.

## Optimizations that make it hold

1. **Plan once, ground locally** — the model writes each step's target as literal on-screen text; OCR + string matching turns that into coordinates in milliseconds.
2. **Two-stage OCR** — crop to the foreground window first (≈130 ms, less clutter, better accuracy); full frame only when the crop yields nothing.
3. **Idle fast path + probe** — `GetLastInputInfo`; if the user hasn't touched mouse/keyboard for `idleSkipMs` (2.5 s), most watch ticks return without reading the screen, but the engine still runs one real `capture-diff` every `idleProbeMs` (1.5 s). That catches input-free changes (another process opening a window) without giving up the idle saving.
4. **Self-overlay immunity** — after every caption/cursor update the helper re-baselines the fingerprint (`capture-diff {reset:true}`) and the engine ignores changes for `suppressMs` (320 ms); mutations are counted (`_mutating`) so the watch tick never races an overlay update. Without this, drawing the caption itself looked like a screen change.
5. **Precomputation** — cursor distance field, annulus pixel list, conic-angle table and arrow fill/outline/shadow masks are built once per radius; caption frames are cached by content (hover variants included), the soft shadow is cached per geometry, and text glyph masks are cached per string.
6. **Warm-up** — the helper starts the Python OCR worker during `init`, so the first OCR does not pay the ~0.8–1.5 s interpreter + winrt import cost.
7. **Cheap change detection** — 40×24 HALFTONE fingerprint (mean luminance delta), threshold 0.006; a 150 ms poll interval with a ~30 ms cost only while the user is active. The threshold is above the measured idle noise (0.0002–0.0004) yet below a small popup’s delta (0.011–0.016); at 0.02 such popups were silently missed.
8. **Early feedback everywhere** — `start()` shows the thinking caption before the planner call; transitions show "看到新界面，正在识别" immediately; fallback paths always have a caption on screen before the model is called.

## Reproduce

```bash
npm run setup:ocr                 # once: private venv with winrt OCR bindings
node scripts/dev-demo.mjs         # real screen, live OCR anchors, stub planner
node scripts/smoke-helper.mjs     # helper protocol + timings (capture / OCR / JPEG)
```

`dev-demo.mjs` prints a `latency` block:

```json
{ "count": 3, "p50Ms": 222, "p90Ms": 252,
  "transitions": [ { "step": 1, "source": "ocr", "totalMs": 222, "ocrMs": 217, "matchMs": 1, "visionMs": 0 }, ... ] }
```

Acceptance thresholds checked by the demo: `grounded: true`, every transition `source: "ocr"`, `p50Ms < 1000`.

## Tuning knobs

| Setting | Effect |
|---|---|
| `watchIntervalMs` (140) | lower → faster detection, more CPU while active |
| `settleMs` (120) | lower → faster, but may OCR mid-animation (a retry after `retrySettleMs` compensates) |
| `changeThreshold` (0.006) | lower → catches smaller changes (checkbox tick, popup), more false positives. Measured idle noise is 0.0002–0.0004; a WorkBuddy account menu was 0.011–0.016 |
| `idleSkipMs` (2500) | higher → more idle skipping; lower → catches animation-driven changes sooner |
| `idleProbeMs` (1500) | maximal delay before an input-free screen change is noticed; lower → higher idle CPU |
| `suppressMs` (320) | window after own overlay updates during which changes are absorbed |
| `reasoningEffort` (`low`) | planner / fallback latency vs quality |
| `maxWidth`/`quality` for planner JPEG | 1280 / 72 → 1024 / 70 saves ~30 ms if planner upload is the bottleneck |
