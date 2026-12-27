# dsh-screen-guide

> A **guided-teaching** plugin for DeepSeek Harness (DSH): the AI watches your screen, points at the exact spot with a **color-shifting animated cursor**, and tells you which keys to press in a **floating mini caption** — it shows the way, it never does the work for you.

English | [中文](README.zh.md)

![Synthetic preview of the aurora cursor and floating caption](assets/preview-en.png)

*Synthetic preview — drawn by the helper's own `Canvas` and `CaptionWindow` renderers; it contains no screen capture.*

---

## What it does

Ask "how do I install Python and add it to PATH?", "how do I fix this setting?", or "how do I start this problem?" — a normal assistant would just do it for you. **Screen Guide does the opposite**:

- It reads the current screen and splits the task into 3–8 small steps.
- Each step is shown with a **dynamic colored cursor** (arrow inside a conic rainbow ring with a travelling glint, ripples and sparkles, hue continuously cycling) pointing at the target, plus a **mini caption** docked at the bottom that spells out the keys to press.
- Do it right and it advances by itself; stall and hints escalate in three levels; click the wrong thing and it only nudges you back — it never takes over mouse or keyboard.
- When you finish, a short review card recaps what you just learned.

## Highlights

| | |
|---|---|
| **Sub-second transitions** | Interface changes run through a local pipeline (capture diff → OCR → anchor match → draw) with **measured p50 222 ms / p90 252 ms** — no vision model in the loop |
| **Aurora cursor** | Arrow pointer inside a conic rainbow ring (hue sweeps around the band + a rotating white glint), breathing halo, expanding ripples, orbiting four-point sparkles; three emphasis levels (the longer you stall, the faster and bolder it moves); the ring fits the anchor's bounding box (point-only anchors keep the baseline radius; arrow size is fixed) |
| **Floating keycap caption** | Soft-shadow card with a step-progress pill, step hint, a one-line "why", keycap-style keys (`Ctrl` + `Shift` + `Esc`), raised 下一步 / 重来 / 停止 buttons; never steals focus |
| **Three-level teaching hints** | L1: point + one sentence · after 6 s → L2: what you should see when done · after 14 s → L3: full walkthrough of the step |
| **Click verification** | Lightweight left-button polling (no hooks). Only for `click` steps: click the target and the screen is re-checked ~0.4 s later, so small-diff results (checkboxes) advance too. Clicking an input to focus a type step is not treated as completion |
| **Wrong-click coaching** | Clicking elsewhere shows "that's not the target — look at the circle" and re-emphasizes the pointer. It never clicks for you |
| **Confirmed stop** | In a running guide, 停止 first asks 要停止本次引导吗？ with 确认停止 / 继续引导, so one click cannot end the session; 继续引导 restores the step. The API stop and paused-card stop stay immediate |
| **Sensitive-window auto pause** | Foreground title/process matching password, payment, banking, remote-desktop patterns pauses and hides the guide; resumes when you leave. `Ctrl+Alt+P` pauses anytime |
| **Local first** | Screenshots stay on your machine; only "plan the steps" and the OCR-miss vision fallback upload a downscaled JPEG to the vision model configured in DSH. A boxed fallback adds one zoomed re-check of that crop |
| **No API keys** | Uses the DSH host's model route and `attachments` service; the plugin never reads or stores credentials |

## Measured performance (2560×1600 @150% DPI, Windows 11, zh-Hans OCR)

| Stage | Measured |
|---|---|
| Interface change → cursor visible (OCR path, `scripts/dev-demo.mjs`) | **p50 222 ms · p90 252 ms** (3 transitions, 2026-12-27) |
| Foreground-crop OCR (2163×1353) | 126–131 ms |
| Full-screen OCR (2560×1600) | 326–392 ms |
| Screen capture (GDI BitBlt, virtual desktop) | 24–35 ms |
| Change fingerprint (40×24 luminance diff) | 27–46 ms; **skipped after 2.5 s without input (≈0 ms)** |
| Aurora cursor render (304×304 at base 44; up to 558×558; 150% DPI) | base 44: p50 2.6 ms / frame (avg 2.7, p90 3.2); local radius sweep: 60 → 4.5 ms, 80 → 7.0 ms, 96 → 9.3 ms |
| Caption redraw | ~45 ms cold (first shadow), ~10–16 ms per new step, ~0.1 ms cached |
| JPEG for planner/fallback (1280 wide q72) | 90–100 ms |
| Step planning (one vision call) | depends on model/network; **not** part of the transition metric above |

> Latency targets: first plan 1–2 s (caption immediately shows "正在思考步骤…"); interface transitions p50 ≤ 0.8 s, p90 ≤ 1.5 s; vision fallback only when the anchor is missing (1.5–2.5 s, with an instant "看到新界面，正在识别…" caption; a boxed fallback adds one 3× zoomed re-check).

## Install

**Requirements**: Windows 10/11 x64 · DSH desktop (Cordis plugin system; verified on 0.3.0-rc.5) · Node ≥ 20.

1. Clone and install dependencies:

   ```bash
   git clone https://github.com/wange-11/dsh-screen-guide.git
   cd dsh-screen-guide
   npm install
   ```

2. Install local OCR support (once, ~1 minute, ~30 MB):

   ```bash
   npm run setup:ocr
   ```

   Creates a private venv at `~/.dsh-screen-guide/py` with the `winrt-Windows.Media.Ocr` bindings and uses **Windows built-in OCR** (offline, free).  
   Optional: without it the plugin still works via vision-model fallback, just slower (1.5–2.5 s per transition). You can also call `screen_guide_setup(action="install")` from chat.

3. Install the plugin into DSH (either way):

   - **CLI**: `dsh plugin --profile desktop add link:<absolute path to this folder>`
   - **Plugin center**: DSH → Plugins → Install from local directory → pick this folder.

4. Restart DSH (or wait for hot reload). The plugin appears as "屏幕引导 · 跟着圈自己动手".

## Usage

Just talk to DSH, e.g.:

> Teach me how to install Python and tick "Add Python to PATH"  
> Show me how to share this folder step by step  
> Walk me through this problem

The chat model calls `screen_guide_start(task)`, then:

- a **dynamic colored cursor** points at where to click and the **caption** appears at the bottom;
- follow it — the guide advances automatically;
- stall a few seconds and the hint gets more specific; wrong clicks get a gentle nudge;
- caption buttons 下一步 / 重来 / 停止, hotkey `Ctrl+Alt+P` (pause/resume), and a status pill in the bottom-right corner of DSH are always available.

### Tools exposed to the chat model

| Tool | Purpose |
|---|---|
| `screen_guide_start` | `{ task, app? }` — capture screen → plan steps → locate & show step 1 |
| `screen_guide_status` | Step index, current hint, paused state, latency p50/p90 |
| `screen_guide_control` | `{ action: next \| retry \| pause \| resume \| stop }` |
| `screen_guide_setup` | `{ action: check \| install }` — local OCR dependency check/install |

## Configuration

Edit the `config:` block of `dsh-screen-guide` in `cordis.patch.yml` (all keys optional):

| Key | Default | Meaning |
|---|---|---|
| `provider` / `model` | `""` | Empty = follow DSH default model; or pin a faster vision model |
| `reasoningEffort` | `low` | Planner/fallback effort; `low` is fastest |
| `planMaxSteps` | `8` | Max steps per plan |
| `watchIntervalMs` | `140` | Change-detection poll interval |
| `changeThreshold` | `0.006` | Luminance delta that counts as "interface changed" |
| `advanceThreshold` | `0.035` | Bigger delta that alone can mark a step done |
| `settleMs` / `retrySettleMs` | `120` / `220` | Settle wait after change / retry gap when nothing was found |
| `suppressMs` | `320` | Ignore change detection right after our own overlay updates |
| `idleSkipMs` | `2500` | Skip screen reads while the user has been idle this long |
| `idleProbeMs` | `1500` | While idle, still re-check the screen this often (catches input-free changes) |
| `escalateMs` / `escalate2Ms` | `6000` / `14000` | Hint escalation times |
| `pauseHotkey` | `Ctrl+Alt+P` | Global pause/resume hotkey |
| `autoAdvance` | `true` | Advance on interface change |
| `fallbackToVision` | `true` | Use the vision model when anchor matching misses |
| `accent` | `#ff5a1f` | Starting hue of cursor & caption accent |
| `ringRadius` | `44` | Baseline cursor halo radius in logical px (clamped 24–96). Bbox anchors are fitted to the target; point-only anchors use this value |
| `ocr.enabled` / `ocr.pythonPath` | `true` / `""` | Local OCR switch / explicit Python |
| `sensitivePatterns` | password, payment, bank… | Window keywords that pause the guide |

A subset of settings can be changed live via `PUT /dsh-screen-guide/settings` (Origin + Content-Type checked, whitelisted keys).

Environment: `SSG_DATA_DIR` (data dir, default `~/.dsh-screen-guide`), `SSG_PYTHON` (explicit Python).

## How it works

```
DSH host process (Cordis plugin, lib/)
  index.js   tools + routes + UI pill injection
  engine.js  GuideEngine state machine
     start : capture → vision model plans once → steps with text anchors
     watch : every 140 ms ask helper "did the screen change?"
     change: settle → capture → OCR (foreground crop → full frame) → anchor match
             hit  → move cursor + update caption (no model call, ~0.3 s)
             miss → vision fallback (0..1000 coords) → boxed: 3× zoomed re-box → else suggest "重来"
  text.js anchor matching · prompts.js prompts + JSON repair · vision-refine.js 3× crop re-check · cursor-size.js bbox → ring radius · llm.js host vision access
        │ JSON-lines over stdio                          │ HTTP /dsh-screen-guide/*
  helper/ (Node + koffi, no compiler needed)              client/pill.js status pill
     capture.js  virtual-desktop BitBlt + 40×24 fingerprint + idle fast path
     cursor.js   GuideCursor: aurora conic ring, glint, ripples, sparkles
     caption.js  CaptionWindow: shadow card, step pill, keycaps, buttons
     index.js    command server, click polling, hotkey polling, foreground info
     ocr-client.js ─spawn─▶ ocr-worker.py (Windows.Media.Ocr via winrt, private venv)
```

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · latency budget & measurements: [`docs/LATENCY.md`](docs/LATENCY.md).

### Why transitions stay under one second

1. **The vision model stays out of normal transitions** — it plans once at the start, and is called during a transition only when OCR cannot find the anchor. A boxed fallback answer gets one extra 3× zoomed pass to put both the ring and the hit box on the actual control; OCR-matched transitions call no model.
2. **Local anchor matching** — the planner writes each step's target as text visible on screen; after a change, OCR text is normalised and matched by containment + bigram Dice (tolerates spaced CJK, punctuation, single-char misreads) in 1–3 ms.
3. **Two-stage OCR** — foreground window crop first (~130 ms), full screen only if needed (~330 ms).
4. **Idle skip with a heartbeat** — `GetLastInputInfo`; no input for 2.5 s → skip most screen reads, but still run one real diff every `idleProbeMs` (1.5 s), so an app that opens on its own is noticed.
5. **Own overlay never trips the detector** — after drawing, the current screen becomes the diff baseline and changes are briefly suppressed.
 6. **Precomputation** — cursor distance field, conic-angle table and arrow SDF masks are computed once per fitted radius (2.6 ms/frame p50 at the base radius); caption frames are cached per content and the soft shadow is cached per geometry.
7. **Warm-up** — the helper spawns the OCR worker on init, so the first OCR is not delayed by a cold start.

## Privacy & safety

- Cursor window is click-through (`WS_EX_TRANSPARENT`); caption is non-activating (`WS_EX_NOACTIVATE`); the plugin **never** synthesises clicks or keystrokes.
- Capture and OCR stay local; only the planner and the OCR-miss vision fallback upload downscaled JPEGs (a 1280-wide frame, plus one zoomed crop when a boxed fallback is re-checked). OCR-matched transitions upload nothing.
- `~/.dsh-screen-guide/guide.log` records events, timings and error codes only — never screen content — capped at 400 lines.
- Sensitive windows auto-pause; `Ctrl+Alt+P` pauses globally; in a running guide 停止 asks for confirmation; `screen_guide_control(stop)` ends immediately.

## Development

```bash
npm test                        # 67 unit tests (node --test)
npm run check                   # syntax + manifest file check
node scripts/smoke-helper.mjs   # helper end-to-end: capture / OCR / cursor / caption
node scripts/dev-demo.mjs       # real-screen dry run (live OCR anchors, no API key needed)
npm run overlay                 # cursor + caption only, screenshots to out/
npm run setup:ocr               # install local OCR dependencies
```

## Limitations & roadmap

- **v0.2 is Windows 10/11 only**; macOS needs its own helper (protocol and host side are decoupled).
- Multi-monitor: capture covers the virtual desktop and cursor coordinates are virtual-screen; the caption docks on the primary monitor's work area.
- Vision-fallback coordinates (0..1000) remain approximate — a boxed answer is re-checked on a 3× crop, but the fallback is a safety net, not the main path.
- Plan quality depends on the configured vision model; use one with image input (e.g. `deepseek-v4.1-flash`).
- Roadmap: optional input hooks for exact completion detection, replay/learning reports, voice narration, multi-monitor caption, marketplace listing.

## License

[MIT](LICENSE) © 2026 wange-11
