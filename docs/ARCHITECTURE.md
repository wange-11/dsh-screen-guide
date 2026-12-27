# Architecture

`dsh-screen-guide` has three cooperating parts:

1. **Host plugin** (`lib/`) — runs inside the DSH (Cordis) host process. Registers agent tools, serves local HTTP routes and runs `GuideEngine`.
2. **Native helper** (`helper/`) — a long-lived Node child process that owns everything needing Win32: screen capture, the layered overlay windows (cursor + caption), foreground inspection, click/hotkey polling, and the OCR worker.
3. **OCR worker** (`helper/ocr-worker.py`) — Python process using `Windows.Media.Ocr` through `winrt-*` packages in a private venv.

```
┌──────────────────────── DSH host (Cordis) ────────────────────────┐
│ lib/index.js   apply(ctx, config)                                  │
│   ├─ tools.register(screen_guide_start|status|control|setup)       │
│   ├─ ctx.inject(['webServer']) → lib/routes.js                     │
│   └─ GuideEngine (lib/engine.js)                                   │
│         ├─ VisionLLM (lib/llm.js) → ctx.llm.stream + ctx.attachments
│         ├─ text.js findAnchor()   (pure, unit-tested)              │
│         └─ HelperClient (lib/helper-client.js)                     │
└──────────────┬─────────────────────────────────────────────────────┘
               │ JSON-lines over stdin/stdout (helper/index.js)
┌──────────────▼─────────────────────────────────────────────────────┐
│ helper/                                                            │
│   capture.js  ScreenCapturer: DIB BitBlt + 40×24 fingerprint       │
│   cursor.js   GuideCursor: SDF-rendered animated pointer           │
│   caption.js  CaptionWindow: shadow card, step chip, keycaps, buttons    │
│   render.js   Canvas (premultiplied BGRA) + GDI text rasterizer    │
│   windows.js  LayeredWindow: WS_EX_LAYERED + UpdateLayeredWindow   │
│   win32.js    koffi bindings (user32/gdi32/kernel32)               │
│   ocr-client.js ── spawn ──▶ ocr-worker.py (Windows.Media.Ocr)     │
└────────────────────────────────────────────────────────────────────┘
```

## Host plugin

`apply(root, config)` in `lib/index.js`:

- `normalizeConfig(config)` clamps and validates every setting (`lib/config.js`).
- Creates the ring-buffer logger (`~/.dsh-screen-guide/guide.log`, 400 lines, events/timings only).
- Creates `HelperClient`, `VisionLLM`, `GuideEngine`.
- Registers four tools via `ctx.tools.register` (falls back to `ctx.inject(['tools'])` if the service appears later).
- On `webServer` availability registers routes (`lib/routes.js`).
- **No page script is injected.** The native helper caption is the only guidance UI. The old pill file, its script route and the `webserver/index-inject` listener are gone; `/dsh-screen-guide/status` is an idle-only compatibility stub so a page that loaded an old pill hides itself.
- `ctx.on('dispose')` tears everything down (engine timers, helper shutdown, route disposers).

### Tools (`lib/tools.js`)

| Tool | Parameters | Notes |
|---|---|---|
| `screen_guide_start` | `task` (required), `app` | Calls `engine.start()`; returns the one live first step, thinking timings, latency; `render` produces a Chinese summary for the chat model |
| `screen_guide_status` | — | `engine.status()` |
| `screen_guide_control` | `action`: next / retry / pause / resume / stop | next = look at the current frame and think a new step; retry = rethink and replace the current hint; `engine.control()` |
| `screen_guide_setup` | `action`: check / install | Checks helper OCR info or runs `scripts/setup-ocr.mjs` |

### GuideEngine state machine (`lib/engine.js`)

States: `idle → planning → guiding ⇄ paused → finished | error`.

There is no upfront plan. `steps` is an append-only short history of prompts offered (retry replaces the current item); no total is known. The caption shows “第 N 步” only (`total: null` in status; `stepsOffered`, `thinkCount`, `thinkMs`, `thinkTotalMs` are exposed).

```
start(task, app?)
  ├─ immediate caption: thinking "正在看屏幕，想下一步"
  ├─ capture frame (raw + 1280px JPEG) + foreground + related installed apps
  ├─ VisionLLM.ask(DECISION_SYSTEM, buildDecisionPrompt(...), jpeg)  ← one live call
  ├─ normalizeDecision(parseJsonLoose(text)) → step | done | blocked
  ├─ step: keep as the current history item, ground it on the SAME frame
  ├─ start watch loop (setInterval watchIntervalMs), schedule escalation
  └─ done / blocked: finish with the model's message
```

A prompt rule also says that when the target application already occupies the foreground, the guide should continue inside that window instead of telling the user to open its desktop icon again. The decision contract asks for exactly one next step: `{status, app, message, step:{goal,hint,why,action,keys,typeText,anchor:{text,near,bbox,confidence},fallback,expect}}`; `anchor.bbox` is a tight 0..1000 `[x1,y1,x2,y2]` box, or null. A finite `anchor.confidence` (0–1) is kept by `normalizeStep` (clamped, two decimals); it is the model's own estimate and is used only by the ≥ 0.85 shortcut below. `buildDecisionPrompt` supplies the task, app, foreground process/title, up to 16 related installed-app candidates (none imply a visible icon), up to six earlier prompts and a reason cue (`start`, `screen-change`, `click`, `next`, `retry`). The prompt forbids planning ahead and the model answers with one step, or `done` / `blocked` with a short message.

Watch loop (`_watchTick`, guarded by `_watchBusy`, `_changeBusy`, `_mutating`):

```
helper.capture-diff { idleSkipMs }   (a probe without idleSkipMs runs every idleProbeMs)
  changed < threshold  → maybe _checkSensitive() (throttled 800 ms)
  changed ≥ threshold  → record _lastMotionAt; wait for quiet
        still motion (any tick ≥ threshold) → reset the wait; no decision
        quiet for changeStableMs → one _handleChange()
        settle wait → capture frame + JPEG + foreground → thinking caption
        → _thinkDecision('screen-change') → _applyDecision(...)
             step    → ground it (OCR first, then the decision bbox, then vision fallback)
             done    → finish
             blocked → finish with the model's reason
```

The stability gate (`changeStableMs`, default 600 ms; clamp 0–5000) turns motion into a change only after the screen has been quiet that long. A loading animation keeps updating `_lastMotionAt` and logs `change-pending` once per burst; after the wait the watcher logs `change-stable` and starts exactly one fresh decision. `changeStableMs: 0` disables the gate for fast tests. Every settled screen change asks a fresh question about the new frame — there is no next-anchor comparison and no `autoAdvance` setting. A verified click also recaptures and thinks (reason `click`). Manual `next` recaptures and appends a new decision; `retry` recaptures and replaces the current history item. While the call is pending the caption says “看到新界面，正在想下一步” / “好，你在继续，正在看下一步” / “再看一眼，重新想一次”. A failed decision shows “刚才没想出来下一步” with 再想一次 / 下一步 / 停止 buttons. Events: `think-start`, `think`, `think-error`, `think-failed`; `thinkMs` is the last decision and `thinkTotalMs` accumulates all of them.

`_ocrTwoStage(frame, fg, evaluate)`:

1. Crop to the foreground window (if it covers < 88% of the frame and is at least 160×80) → OCR crop. Coordinates are offset back to screen space.
2. If `evaluate(lines)` found nothing → OCR the full frame.

`_resolveStep» grounds the decision locally. If the step names visible `anchor.text», two-stage OCR with `findAnchor» (threshold 0.6) supplies the pixel anchor; a valid `anchor.bbox» from the same decision becomes `expectedRect» for that search, rejecting candidates whose centre lies outside the box padded by `max(24, min(w,h)×0.75)» px. If OCR misses, `normalizeFallback({found:true,bbox,confidence})` turns the bbox into a candidate anchor with `rect` and source `vision` (`vision-anchor {from:'decision'}`). If `anchor.confidence` is a finite number of at least 0.85, this candidate is used directly (also logging `vision-anchor-direct`) and the zoomed pass is skipped. Otherwise `_refineVisionAnchor` takes an adaptive crop (360–960×240–600 JPEG px), enlarges it 2× or 3× and asks one focused `refine` vision call (`buildVisionRefinePrompt`) to re-box the actual control before mapping the box back. Refinement only applies to boxed answers below that threshold, never OCR. An unverified box is discarded: a refine error or `found:false` logs `refine-miss` and leaves no anchor, so when `fallbackToVision` is on the separate `FALLBACK_SYSTEM` / `buildFallbackPrompt` full-frame locator runs; its answer can be refined again. Events include `vision-anchor`, `vision-anchor-direct`, `vision-refined`, `refine-miss`, `fallback-error`, `refine-error`. `visionMs` covers both. `_groundCurrent` is a locating wrapper: it sets `s.locating = true`, shows the decided hint immediately with `buttons: []` and chip `第 N 步 · 找位置中`, and only after grounding shows the normal ring and buttons card. Transitions add `hintMs` (decision trigger → first hint), and `status()` exposes `locating`. A pause or stop confirmation that arrives while grounding is in flight still wins: its caption is not replaced by the late `_showStep`. A candidate that covers less than 85% of its OCR line is weighted by `0.2 + 0.8 × coverage», so a word inside a chat sentence cannot become an anchor; the prompt requires an actionable label and a Win-search path when no shortcut is visibly confirmed. Each transition in `s.transitions» records `source», `ocrMs», `matchMs», `visionMs», `thinkMs», `totalMs»; `status()» exposes p50/p90.

Click handling:

- Helper polls `GetAsyncKeyState(VK_LBUTTON)` every 25 ms and emits `{event:'click', x, y}`.
- `_onGlobalClick`: for `action: 'click'` steps only, inside the anchor rect (+10 px) or within `max(46, ringRadius*1.25)` px → schedule `_verifyAfterClick` after 380 ms. It captures a fresh frame and foreground, then calls `_thinkDecision('click')` and applies the resulting `step` / `done` / `blocked`. For type / key / scroll / wait / read steps an anchor-hit click is just a focus click: it never arms verification and never counts as completion; those steps move on from a real screen change or 下一步.
- Outside → gentle correction caption (“这里不是目标位置…”) + re-emphasize cursor (throttled 4.5 s).
- Caption buttons arrive as `caption-click` events (`next` / `retry` / `stop` / `resume`); global clicks within 300 ms after a caption click are ignored. In a running guide, `stop`/`close` opens a confirmation card with 确认停止 / 继续引导; only a second stop calls `control('stop')`, while `stay` restores the step and reschedules escalation. `_stopConfirm` also makes `_onGlobalClick` ignore clicks while the card is shown. Caption buttons fire only when left-button down and up hit the same button, so a stray mouse-up or drag cannot trigger one. The paused-card stop and programmatic `stop` end directly.

Escalation:

- `_escalate(2)`: caption `why` becomes “完成后：…” (or fallback), cursor emphasis 2.
- `_escalate(3)`: caption title becomes “目标：…”, `why` merges hint + position + expectation, cursor emphasis 3.
- Every new decision or retry resets the timers; the text and action come from that step (no precomputed next hint).

Sensitive windows: every ~800 ms (only when the diff is quiet) `foreground()` is compared against `sensitivePatterns`; hit → `pause({reason:'sensitive'})`; leaving → auto `resume`.

Finish: `_finish(kind, message)` hides the cursor, shows the review caption (green check badge for `done`), records a summary (`stepsOffered`, `thinkCount`, `thinkMs`, `thinkTotalMs`, durations), and auto-hides after 9 s.

## Native helper (`helper/`)

### Protocol (JSON-lines on stdio)

Requests `{ id, cmd, ...args }` → responses `{ id, ok, ... }`; unsolicited events `{ event, ... }`.

| Command | Args | Response |
|---|---|---|
| `init` | `config {dataDir, pythonPath, ocr, accent, ringRadius, pauseHotkey}` | metrics, scale, hotkey VKs; warms OCR worker |
| `ping` | — | `{ok, pong, version}` |
| `info` | — | scale, metrics, work area, foreground, OCR info |
| `foreground` | — | `{foreground:{hwnd,pid,title,exe,process,rect}}` |
| `capture-diff` | `{reset?, idleSkipMs?}` | `{changed, raw, ms, idle?}` — `reset` re-baselines, `idleSkipMs` skips capture when idle |
| `capture-frame` | `{jpeg?, maxWidth?, quality?}` | raw BGRA frame path, size, optional base64 JPEG |
| `ocr` | `{path?, width?, height?, crop?}` | `{ok, lines:[{text,x,y,w,h,words[]}], ms, cropped?}` |
| `overlay-show` | `{x, y, radius?, color?, emphasis?}` | shows GuideCursor with tip at (x, y) |
| `overlay-hide` | — | hides cursor |
| `caption-show` | `{state}` | shows/replaces caption; `state.mode`: hint / thinking / paused / done / hidden |
| `caption-hide` | — | hides caption |
| `hotkey-set` | `{keys}` | parse `Ctrl+Alt+P` style combos |
| `shutdown` | — | cleanup & exit |

Events: `ready`, `caption-click {id}`, `hotkey {action:'pause'}`, `click {x, y, button}`.

### Win32 layer (`win32.js`)

koffi FFI to `user32.dll`, `gdi32.dll`, `kernel32.dll`; structs `POINT`, `SIZE`, `RECT`, `BLENDFUNCTION`, `BITMAPINFOHEADER`, `WNDCLASSEXW`, `LASTINPUTINFO`. `initDpi()` calls `SetProcessDpiAwarenessContext(-4)` **before any metric/capture/window call**; `uiScale()` = `GetDpiForSystem()/96` (1.5 on the test machine).

### Capture (`capture.js`)

- Top-down 32-bit DIB of the virtual desktop; `BitBlt(..., SRCCOPY | CAPTUREBLT)`.
- `diff()`: `StretchBlt` with `HALFTONE` into a 40×24 DIB → luminance vector → mean absolute difference vs previous (0..1).
- `capture()`: grab + copy out BGRA (15.6 MB at 2560×1600).
- `downscaleBgraToRgba` (area average) + `encodeFrameJpeg` (jpeg-js, q72, 1280 wide).

### Layered windows (`windows.js`)

`LayeredWindow` registers a per-instance window class with a JS `WndProc` (koffi callback), creates a `WS_POPUP` window with `WS_EX_LAYERED | TOPMOST | TOOLWINDOW | NOACTIVATE` (+ `TRANSPARENT` for click-through), and presents a premultiplied BGRA canvas via `UpdateLayeredWindow(..., AC_SRC_ALPHA)`. Immediately after creation both cursor and caption call `SetWindowDisplayAffinity(hwnd, 0x11)` (`WDA_EXCLUDEFROMCAPTURE`, best effort); `captureExcluded` records success, so our own GDI captures omit both overlays and cannot feed their animation back into the diff or a decision. Messages are pumped non-blockingly from a 50 ms `setInterval` (`PeekMessageW`), so the Node event loop is never blocked.

### GuideCursor (`cursor.js`)

The anchor's bounding box drives the ring size: `cursorRadiusFor` takes the logical half-diagonal (box divided by the helper DPI scale) plus a gap of 8–16 logical px (10% of the longer side, clamped), multiplies by `ringRadius` / 44, and clamps to 24–96 logical px. OCR words and refined vision boxes have a `rect`; point-only anchors (or invalid geometry) keep `ringRadius`. `init` returns the helper `scale` once, and `status().current.cursorRadius` reports the logical radius on screen. The arrow glyph stays at a fixed size.

Window size follows the fitted radius: 304×304 px at logical radius 44 on 150% DPI, up to 558×558 at the 96 cap (208×208 at the 24 floor). A radius change rebuilds the window and canvas; `_init` clears the old 33 ms interval before it destroys the previous window, so only one animation loop stays alive. Precomputed once per radius: per-pixel distance array, the active annulus pixel list, the polar-angle array for the conic band, and arrow masks (fill coverage by 2×2 supersampling, outline band from the polygon SDF, soft shadow from the shifted SDF). Each frame (33 ms timer):

- hue = base + elapsed/5600·360; `hslToRgb` gives the frame colour;
- ring: breathing radius, soft halo, two staggered expanding ripples (hue-shifted), inner tint + centre glow, then an **aurora** main ring — a conic hue band (720-entry HSL LUT, 95° hue spread around the circle) with a rotating white glint and white outer/inner keylines;
- three orbiting sparkles (hue-shifted, twinkling) with four-point flares;
- arrow: tap bob along its own axis, soft shadow → coloured outline → near-white fill tinted 6% with the hue.

Emphasis 1–3 multiplies animation speed (×1, ×1.45, ×1.9), ripple amplitude and halo strength. Measured render cost at the default logical radius 44: p50 2.6 ms/frame (avg 2.7, p90 3.2; 120 frames). A local radius sweep gave ~4.5 ms/frame at 60, ~7.0 ms at 80 and ~9.3 ms at the 96 cap; the precomputed field and window grow with radius.

### CaptionWindow (`caption.js`)

Fixed bottom dock: the visible card sits at `y = workArea.bottom − 44·scale − cardHeight`; a transparent 20-logical-px margin around it holds the soft drop shadow (cached by geometry). Layout is computed from measured text; the window is recreated only when its size changes. Frames are cached by `JSON(state, hover, dotPhase)` (bounded to 24).

Contents: a step chip (第 N 步, no total), 17 px/600 title (wraps to available width), right-aligned raised buttons (primary = accent with a top highlight), optional "why" line, optional keycap row (`label [key] + [key] …`) with a bottom lip, green check badge for `tone: 'done'`, three animated dots for `thinking` (320 ms timer). Hover highlights buttons via `WM_MOUSEMOVE`; `WM_LBUTTONUP` hit-tests buttons and emits `caption-click`. `WS_EX_NOACTIVATE` keeps keyboard focus in the app being taught.

### Text rendering (`render.js`)

`TextRasterizer` draws white text on a black 32-bit DIB with GDI `DrawTextW` (`ANTIALIASED_QUALITY`, `Microsoft YaHei UI`) and uses the red channel as coverage; results are cached per `(text, size, weight, maxWidth)`. `Canvas` provides premultiplied rounded rects/circles/round-capped line strokes/mask and blit compositing with 1 px analytic anti-aliasing.

### OCR worker (`ocr-worker.py`, `ocr-client.js`)

- Requests: `info`, `ocr {path,width,height}`, `ping`, `quit`.
- Frame arrives as a raw BGRA file; `SoftwareBitmap(BGRA8)` is built via `DataWriter.detach_buffer()` → `copy_from_buffer` (no image encoding), then `OcrEngine.recognize_async`.
- Lines and words with bounding boxes are returned in frame pixels.
- `OcrClient` resolves Python: explicit config → `SSG_PYTHON` → plugin venv (`~/.dsh-screen-guide/py/Scripts/python.exe`) → DSH runtime Python → `python`. The helper warms it up on `init`.

## Security model

- Overlay cursor is click-through; caption is non-activating; no input synthesis anywhere in the codebase.
- Local routes validate `Origin` (dsh-app://, localhost, file://) and require `application/json` for writes; settings keys are whitelisted and value-checked.
- Logs contain no screen content; screenshots never leave the machine except as the 1280-wide JPEG sent for each live next-step decision or fallback (plus one zoomed crop for a lower-confidence boxed refine).
- The helper only listens on stdio (no TCP port).

## File map

| Path | Role |
|---|---|
| `lib/index.js` | plugin entry |
| `lib/engine.js` | GuideEngine |
| `lib/text.js` | anchor matching |
| `lib/prompts.js` | decision/fallback prompts, JSON repair, normalisation |
| `lib/vision-refine.js` | 3× crop-and-zoom for the vision anchor re-check |
| `lib/cursor-size.js` | bbox → target-fitted cursor radius (24–96 logical px) |
| `lib/apps.js` | local shortcut names that overlap the task (look-alike app disambiguation) |
| `lib/llm.js` | host vision model access |
| `lib/helper-client.js` | helper RPC |
| `lib/tools.js` / `lib/routes.js` | tools / HTTP routes |
| `lib/config.js` / `lib/log.js` / `lib/paths.js` | settings, logging, paths |
| `helper/index.js` | helper command server |
| `helper/win32.js` | koffi bindings |
| `helper/capture.js` | capture, fingerprint, JPEG |
| `helper/cursor.js` | GuideCursor |
| `helper/caption.js` | CaptionWindow |
| `helper/render.js` | Canvas + text rasterizer |
| `helper/windows.js` | layered windows + message pump |
| `helper/ocr-client.js` / `helper/ocr-worker.py` | OCR |
| `scripts/*` | setup, smoke tests, demo, syntax check |
| `test/*` | 77 unit tests |
