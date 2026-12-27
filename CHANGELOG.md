# Changelog

## 0.2.10 — 2026-12-27

### Changed
- **A confident decision box skips the extra zoom call.** One-step decisions now include `anchor.confidence` (0–1, clamped and rounded to two decimals by `normalizeStep`). After an OCR miss, a confidence of at least 0.85 uses the decision bbox directly as the visible anchor (`vision-anchor-direct`) instead of calling `_refineVisionAnchor` again. A lower or missing confidence keeps the zoomed re-check, then the full-frame fallback if that fails. 77 tests total.
- **The hint appears while its anchor is still being located.** `_applyDecision` no longer waits behind a generic “正在定位这一步” card: `_groundCurrent` shows the same decided hint at once, with no buttons and the chip `第 N 步 · 找位置中`, while OCR, zoom refinement or fallback runs. The normal ring and 第 N 步 card (with its buttons) replace it only when the anchor is resolved; a paused state or stop confirmation is not overwritten by the late result. `status().locating` is true during this window, and every transition now records `hintMs` (decision trigger → hint visible).
- **Speed-oriented decision prompt.** `DECISION_SYSTEM` now asks for a one-sentence private judgement then the JSON, explains `anchor.confidence` and when a bbox may be used directly. The prompt is slightly longer (2,098 chars); the speed gain comes from avoiding a whole model round-trip on confident boxes and showing the hint before local grounding. No live-model latency benchmark was taken for this release.

## 0.2.9 — 2026-12-27

### Fixed
- **The duplicate small window is gone.** The DSH in-page status pill, its script route and the `webserver/index-inject` listener were removed. `/dsh-screen-guide/status` is now an idle-only compatibility stub (`{ok:true,state:"idle",retired:true}`) so a page that loaded an old script hides it; a stale page cannot show a second 停止 button. The native helper caption is the only guidance window. `test/plugin.test.mjs` asserts zero listeners and no pill route.
- **Our own cursor and caption no longer trip change detection.** Both `LayeredWindow` instances call `SetWindowDisplayAffinity(hwnd, 0x11)` (`WDA_EXCLUDEFROMCAPTURE`, best effort) after creation and record `captureExcluded`; GDI captures are now clean. Previously the animated ring entered both the 40×24 diff and the screenshot sent to the next decision.
- **Loading motion waits for a quiet screen.** New `changeStableMs` (default 600 ms, clamp 0–5000). A threshold-crossing tick records `_lastMotionAt` and returns instead of calling `_handleChange`; the next motion restarts the wait. Only 600 ms without another diff runs one `change-stable` decision (`change-pending` is logged once per burst). This removes the 0.2.8 CAD loop where page loading kept starting fresh steps and `think` calls, and `changeStableMs: 0` keeps fast tests deterministic.
- **The decision bbox is now a prior, not a trusted target.** `findAnchor` accepts `expectedRect` (the decision bbox padded by `max(24, min(w,h)×0.75)` px) and drops OCR candidates outside it. When OCR misses, `_refineVisionAnchor` takes an adaptive 360–960×240–600 crop at 2× or 3× zoom; a failed or malformed re-box is discarded (`refine-miss`), then the full-frame vision fallback runs instead of showing the unverified box. The decision prompt also tells the model to continue inside an already-open foreground window rather than telling the user to click its desktop/taskbar icon again. Added tests for the OCR prior, wide-crop scale, fallback-on-failed-refine and capture exclusion. 77 tests total.

## 0.2.8 — 2026-12-27

### Changed
- **No upfront plan: the guide now thinks about one next step at a time.** The
    3–8 step planner (`PLANNER_SYSTEM`, `normalizePlan`, `planMaxSteps`,
    `planTimeoutMs`) is gone. After start, every real screen change, a verified
    click, 下一步 and 重来 it captures a fresh screenshot and makes one live
    decision (`DECISION_SYSTEM`, tag `think`, at most 1,400 tokens) from the task,
    the app, the foreground window, related installed-app names, and at most six
    earlier prompts. The answer is exactly one step, or `done` / `blocked` with
    a message; there is no total and no next-anchor comparison.
- **A decision can carry its own target box.** One step has `anchor.text`,
    `anchor.near` and an optional tight 0–1000 `anchor.bbox`. After a live
    decision the engine tries OCR on the named text first; if that misses it
    turns the decision's bbox straight into an anchor with a `rect` and does
    the same 360×240 / 3× zoomed re-box. The separate vision fallback runs
    only when neither text nor box produced an anchor. `_verifyAfterClick`
    still runs only for `click` steps; type/key/wait steps only move on from a
    real screen change or 下一步.
- **UI and status no longer invent a denominator.** The caption shows a
    `第 N 步` chip; the status pill shows `第 N 步` while `total` /
    `totalSteps` are null. `stepsOffered`, `thinkCount`, `thinkMs`,
    `thinkTotalMs` and each transition's `thinkMs` make the live cost visible.
    `next` asks for and appends a new step, `retry` asks again and replaces the
    current prompt, and a failed decision offers 再想一次 / 下一步 / 停止.
- **Config and latency docs follow the live loop.** Added `thinkTimeoutMs`
    (45,000 default, 5,000–180,000) for each decision; removed
    `planMaxSteps`, `advanceThreshold`, `autoAdvance`, `planTimeoutMs`.
    README and `docs/LATENCY.md` withdraw the old 0.8 s / 1.5 s OCR-only
    transition target for the full path: a vision call is now part of every
    state. The published p50 222 / p90 252 ms figure is labelled as the local
    remainder with a 0 ms stub decision, not a live round-trip. 77 tests total.
## 0.2.7 — 2026-12-27

### Fixed
- **Changing the cursor radius no longer leaks animation timers.** The adaptive
  ring rebuilds its layered window and canvas for each new target size, but
  `_init` dropped the old 33 ms interval without clearing it. A leaked interval
  kept ticking and rendering the new window beside the fresh one on every
  radius change. `_init` now stops the previous interval first, so the cursor
  always has exactly one animation loop. 77 tests total.

## 0.2.6 — 2026-12-27

### Changed
- **The aurora cursor now sizes itself to the target.** When an anchor has a
  bounding box (an OCR word or a refined vision bbox), the halo is fitted to
  the box half-diagonal plus an 8–16 px logical gap, after converting the box
  through the helper DPI scale. A large button gets a wide ring and a small
  taskbar icon gets a tight one. Point-only anchors (no bbox) keep
  `ringRadius`; the fitted radius is clamped to 24–96 logical px so the
  largest targets stay fast. The arrow keeps a fixed size. 77 tests total.

## 0.2.5 — 2026-12-27

### Fixed
- **Clicking an input to focus a type step counted as completing it.**
  `_verifyAfterClick` was armed for any click inside the anchor, regardless of
  the step action. In the live AutoCAD retry, clicking the address bar caused
  step 2 (type the Autodesk URL) to advance to step 3 about 380 ms after the
  click, before the user could type. Click verification now runs only when
  `step.action === 'click'` (checked both when arming and when the timer
  fires); type / key / scroll / wait / read steps advance only from an actual
  interface change or menu 下一步. 77 tests total.

## 0.2.4 — 2026-12-27

### Fixed
- **Vision-fallback anchors could be tens of pixels off.** When OCR found no
  anchor, the fallback model's 0–1000 point could land between two small
  taskbar icons: the AutoCAD guide circled 57 px from the Edge icon. A
  fallback answer that includes a `bbox` now keeps that box as the
  anchor's clickable `rect`; the guide then crops 360×240 around it,
  enlarges the crop 3× and asks one focused second vision question to
  re-box the actual control. Only a valid re-box replaces the first
  estimate; a failed refinement keeps it. `_anchorHit` checks the rect (±10 px)
  as well as the usual ring reach, so clicking the real control is accepted.
  Normal OCR transitions stay local and make no model call.
- **A stray mouse-up could count as a caption-button click.** A button now
  fires only when the left button goes down and up on the same hit rect; a
  stale `LBUTTONUP`, or dragging between buttons, is ignored. Changing or
  hiding the caption clears the pressed state.
- **A single 停止 click ended a running guide.** The caption's 停止 now opens
  “要停止本次引导吗？” with 确认停止 and 继续引导. Only a second 确认停止 ends
  the guide; 继续引导 restores the step and its hint timer. Escalation timers
  stop while the question is shown, and clicks elsewhere are ignored. The
  pause card's 停止 and the programmatic `screen_guide_control(stop)` remain
  immediate. 77 tests total.

## 0.2.3 — 2026-12-27

### Fixed
- **A small popup could look like “no screen change”.** Watch ticks only enter
  `_handleChange()` when the 40×24 luminance-fingerprint delta reaches
  `changeThreshold`. The old default `0.02` was larger than the measured
  WorkBuddy account-menu delta (`0.011–0.016`), while the idle noise floor is
  only `0.0002–0.0004`. After the guided avatar click opened the menu, the guide
  stayed on step 1 and escalated to hint level 3 because every tick was filtered
  out before OCR. The default and sample config now use `0.006`; a regression
  test covers the noise floor and a `0.012` change that reaches the next
  readable anchor via OCR. 77 tests total.

## 0.2.2 — 2026-12-27

### Fixed
- **A numeric OCR anchor could point at the battery percentage.** For “click the
  96 next to the avatar at bottom-left”, the planner set `anchor.text: "96"` and
  `findAnchor()` matched the taskbar OCR line `也 》 96 ％` (score 0.73) instead
  of the balance. Numeric-only anchors (1–4 digits) are now accepted only when
  they are the whole OCR line; otherwise the vision fallback looks at the
  screenshot using the step's position description. The planner is told to leave
  numeric-only anchor.text empty and describe the location in `fallback`; the
  fallback prompt says not to pick the battery percentage. A regression test
  uses the exact taskbar OCR line.
- **The idle fast-path could ignore an input-free screen change forever.**
  Once the user had been idle for 2.5 s, `capture-diff` returned `changed:0`
  without reading the screen. After WorkBuddy opened from another process the
  guide stayed on step 1 and never noticed the new window. The engine now runs
  one unskipped diff every `idleProbeMs` (default 1500 ms) while keeping the
  cheap idle skip for other ticks; config normalization and a timing regression
  test cover this. Added `idleProbeMs` to both README config tables and the
  latency tuning notes — 54 tests total.
- **A word in the chat title became a fake anchor.** OCR matched `WorkBuddy`
  inside the DSH conversation title as an exact one-word window (score 1) even
  though no shortcut was visible. The planner/locator prompts now forbid
  title/chat/prose text as anchors and plan the Win-search path when no icon is
  confirmed. `findAnchor()` weights candidates that cover less than 85% of
  their OCR line by `0.2 + 0.8 × coverage`, so a sentence word loses to a real
  label; a regression test covers the WorkBuddy title.
- **The planner could be cut off at max-tokens.** A live 4-step WorkBuddy plan
  with 5,086 reasoning characters hit the 1,800-token cap, stopped after
  "找到积分入口" and lacked the actual claim step. The planner now gets 3,600
  tokens and the engine test asserts it has room for eight detailed steps plus
  reasoning.
- **Vision fallback coordinates were in the preview's pixel space.** A `0..1000`
  result was multiplied by the 1280×800 JPEG size instead of the 2560×1600
  physical frame, so the ring and arrow pointed at half the intended location
  (and looked quarter-scale in the preview). `normalizeFallback()` now receives
  `frame.width` / `frame.height` plus the virtual-desktop offset.
  The locator now also returns a tight optional bounding box; a valid `bbox`
  centre is used (less point-placement bias), with x/y as the fallback.
- **Stale escalation timers jumped new steps to hint level 3.** Screen-change,
  click-verify, manual-next and retry changed steps after awaiting OCR/grounding
  without clearing the previous step's timers. Every transition now calls
  `_clearEscalation()` before awaiting, and timer callbacks also verify the
  guide id + step index they were scheduled for.
- **Plugin reloads leaked routes, listeners and helper processes.** A second
  apply now retires the previous instance through a global lifecycle symbol,
  captures the index-inject listener disposer, and replaces a stale duplicate
  route left by an old reload. `HelperClient.stop()` now refuses late calls
  instead of respawning an orphan helper, and disposing an idle engine does not
  wake a cold helper. Added `test/helper-client.test.mjs` plus the cold-dispose
  regression test.
- **Fallback answers were empty for reasoning models.** The fallback call is
  raised from 220 to 800 max tokens, reasoning deltas are counted separately
  from the JSON answer, and `llm` log lines now include reasoningChars,
  finish kind and output tokens (never the reasoning text or screenshot).

### Added
- **Exact local app-name context for the planner.** `lib/apps.js` reads only
  `*.lnk` filenames from the Start Menu (three levels) and desktop shortcut
  folders, then passes up to 16 names overlapping the task or requested app.
  The prompt gets an explicit look-alike rule, e.g. `WorkBuddy` is the domestic
  app and `WorkBuddy AI` the international one; only the user's named app is
  chosen.
- Regression tests in `test/apps.test.mjs`, `test/llm.test.mjs` and the engine
  suite cover the physical-pixel fallback anchor, timer cancellation across
  async grounding, reasoning-stream separation and shortcut ranking —
  54 tests total.
- Cleanup now awaits the final caption hide before stopping the helper, so a
  hot reload no longer logs `caption-error: native helper has been stopped`.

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
