# Changelog

## 0.2.1 — 2026-12-27

### Fixed
- **Screen capture on DSH Desktop/Electron.** Electron's Node runtime rejects
  external ArrayBuffers from `koffi.view()` (`This runtime does not support external
  buffers`), which surfaced from `screen_guide_start` as `Buffer.from(undefined)`.
  `helper/win32.js` now adds `readBytes()`/`writeBytes()` using a copying
  `kernel32.RtlMoveMemory` call; `capture.js`, `render.js` and `windows.js` use
  them for thumbnails, full frames, text masks and layered-window presents.
- Added `test/win32-bytes.test.mjs` (native-memory round-trip and copy semantics)
  — 41 tests total.

## 0.2.0 — 2026-12-27

Visual polish for the cursor and caption window, plus safer scripts.

### Changed
- **Aurora cursor** (`helper/cursor.js`): the main ring is now a conic hue band
  (720-entry HSL LUT, 95° hue spread around the ring) with a rotating white glint.
  Sparkles gained four-point flares; the arrow, halo, ripples and emphasis-aware
  motion remain. The conic angle for every ring pixel is precomputed.
- **Caption window** (`helper/caption.js`): soft-shadow card with a 20 logical px
  shadow margin (cached per geometry, ≤4), pill-style step progress (current step
  highlighted), 17 px/600 title, raised primary button with a top highlight, a
  larger check badge drawn from anti-aliased strokes, and keycap bottom lips.
  Frame cache is bounded to 24 entries; the window reports `winX`/`winY` for cropping.
- `helper/render.js`: `Canvas.strokeLine()` (round-capped analytic AA) and
  `Canvas.blit()` used by the new shadow composite.
- `scripts/smoke-overlay.mjs` crops `out/crop-caption.png` from `caption.winX/winY`.
- `package.json` `overlay` script now points at `scripts/smoke-overlay.mjs` (the old
  target `dev-overlay.mjs` did not exist); `scripts/check-syntax.mjs` now also
  verifies local script paths named by `package.json`.
- Version 0.2.0 (package.json, package-lock.json, lib/index.js, helper/index.js).

### Added
- `test/render.test.mjs`: 5 tests for `roundRectSdf`, `Canvas.strokeLine`,
  `Canvas.blit` and `hslToRgb` — 40 tests total.
- Local out/ benches (not shipped): 120-frame cursor timing and caption compose timing.
- `assets/preview-en.png` and `assets/preview-zh.png`: README previews drawn with the real `Canvas`, `GuideCursor` and `CaptionWindow` renderers (synthetic; no screen capture).

### Measured (2560×1600 @150% DPI)
- Aurora cursor render: p50 2.6 ms/frame (avg 2.7, p90 3.2), 304×304.
- Caption compose: ~45 ms cold (first shadow), 10–16 ms new step, ~0.1 ms cached.
- Interface transition (OCR path): p50 222 ms, p90 252 ms (3 transitions, latest run).
## 0.1.0 — 2026-12-26

First release.

### Added
- DSH host plugin (`lib/index.js`) with four agent tools:
  `screen_guide_start`, `screen_guide_status`, `screen_guide_control`, `screen_guide_setup`.
- GuideEngine (`lib/engine.js`): plan once with a vision model, then handle every
  interface change locally — two-stage OCR (foreground crop → full frame), anchor
  matching, click verification, three-level hint escalation, wrong-click correction,
  sensitive-window auto pause, review card on finish, latency metrics (p50/p90).
- Anchor matcher (`lib/text.js`): normalisation, containment + bigram-Dice fuzzy
  scoring, word-window candidates, `near` tie-breaker.
- Tolerant planner/fallback prompts and JSON repair (`lib/prompts.js`).
- Vision access through the DSH host (`lib/llm.js`): host default model route,
  `attachments.admitPromptContent` for screenshots, streaming, timeouts.
- Native helper (`helper/`): koffi-based Win32 screen capture (virtual desktop,
  DPI aware), 40×24 luminance fingerprint, idle fast-path (`GetLastInputInfo`),
  JPEG encoding, foreground-window inspection, global click polling, hotkey polling.
- **GuideCursor** (`helper/cursor.js`): animated, hue-cycling pointer — arrow cursor
  with coloured outline and soft shadow, breathing ring with white keylines,
  expanding ripples, orbiting sparkles, tap bob; emphasis-aware speed.
- **Caption window** (`helper/caption.js`): bottom-docked mini window with progress
  dots, step hint, "why" line, keycap-style key hints, clickable 下一步 / 重来 / 停止
  buttons (non-activating, hover states), animated thinking dots, green check badge
  on completion.
- Windows OCR worker (`helper/ocr-worker.py`) using `Windows.Media.Ocr` via winrt
  packages in a private venv; `scripts/setup-ocr.mjs` creates it automatically.
- Local HTTP routes + injected status pill (`lib/routes.js`, `client/pill.js`):
  `/dsh-screen-guide/{status,health,control,settings,pill.js}`.
- Tests: 35 unit tests (`node --test test/*.test.mjs`) covering text matching,
  prompts/JSON repair, config clamping, engine flows with fakes, plugin wiring.
- Smoke/demo scripts: `smoke-capture`, `smoke-overlay`, `smoke-click`, `smoke-ocr`,
  `smoke-helper`, `dev-demo`, `check-syntax`.

### Measured (2560×1600 @150% DPI, Windows 11, zh-Hans OCR)
- Interface transition (OCR path): p50 333 ms, p90 348 ms (`scripts/dev-demo.mjs`).
- Foreground-crop OCR: 126–131 ms; full-screen OCR: 326–392 ms.
- Screen capture: 24–35 ms; fingerprint diff: 27–46 ms (skipped entirely while idle).
- GuideCursor frame render: 3.1 ms; caption recompose: ~10 ms (cached: 0.004 ms).
- JPEG 1280 wide q72: 90–100 ms (planner / fallback path only).
