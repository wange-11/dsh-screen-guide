# dsh-screen-guide

> A **guided-teaching** plugin for DeepSeek Harness (DSH): the AI watches your screen, points at the exact spot with a **color-shifting animated cursor**, and tells you which keys to press in a **floating mini caption** — it shows the way, it never does the work for you.

English | [中文](README.zh.md)

![Synthetic preview of the aurora cursor and floating caption](assets/preview-en.png)

*Synthetic preview — drawn by the helper's own `Canvas` and `CaptionWindow` renderers; it contains no screen capture.*

---

## What it does

Ask "how do I install Python and add it to PATH?", "how do I fix this setting?", or "how do I start this problem?" — a normal assistant would just do it for you. **Screen Guide does the opposite**:

- It reads the current screen and asks the vision model for **exactly one next move**. There is no prebuilt step plan: after a screen change, a verified target click, 下一步 or 重来, it captures a fresh screenshot and thinks again, with only a short history of hints it has already shown.
- The step is shown with a **dynamic colored cursor** (arrow inside a conic rainbow ring with a travelling glint, ripples and sparkles, hue continuously cycling) pointing at the target, plus a **mini caption** docked at the bottom that spells out the keys to press.
- Do it right and the new screen prompts the next live decision; stall and hints escalate in three levels; click the wrong thing and it only nudges you back — it never takes over mouse or keyboard.
- When the model can see the task is done, it ends with a short completion card.

## Highlights

| | |
|---|---|
| **One live decision at a time** | No upfront multi-step plan and no invented total. Each screen state gets one fresh vision-model look at the task, current screenshot and the last few hints; it returns **one next step**, or `done` / `blocked`. The caption simply shows the step number (第 N 步) |
| **Local grounding after the decision** | A decision may name literal on-screen text; two-stage OCR + fuzzy anchor matching turns that into coordinates in milliseconds, and its `bbox` narrows candidates to nearby labels. If OCR misses, a bbox with declared confidence ≥ 0.85 is used directly; a lower-confidence box seeds an adaptive zoomed re-check, and an unverified box is discarded before a vision fallback locates the target |
| **Aurora cursor** | Arrow pointer inside a conic rainbow ring (hue sweeps around the band + a rotating white glint), breathing halo, expanding ripples, orbiting four-point sparkles; three emphasis levels (the longer you stall, the faster and bolder it moves); the ring fits the anchor's bounding box (point-only anchors keep the baseline radius; arrow size is fixed) |
| **Floating keycap caption** | Soft-shadow card with a 第 N 步 pill (no fake total), step hint, a one-line "why", keycap-style keys (`Ctrl` + `Shift` + `Esc`), raised 下一步 / 重来 / 停止 buttons; never steals focus; it is the only guidance window |
| **One guidance window** | The helper caption is the only on-screen guide. The old injected DSH page pill, its script and page injector are gone (the `/status` endpoint is only an idle compatibility stub for stale pages), so two duplicate 停止 buttons cannot appear |
| **Three-level teaching hints** | L1: point + one sentence · after 6 s → L2: what you should see when done · after 14 s → L3: full walkthrough of the step |
| **Click verification** | Lightweight left-button polling (no hooks). Only for `click` steps: clicking the target is followed ~0.4 s later by a fresh screenshot and a fresh decision that judges what actually happened. Clicking an input to focus a type step is not treated as completion |
| **Wrong-click coaching** | Clicking elsewhere shows "that's not the target — look at the circle" and re-emphasizes the pointer. It never clicks for you |
| **Confirmed stop** | In a running guide, 停止 first asks 要停止本次引导吗？ with 确认停止 / 继续引导, so one click cannot end the session; 继续引导 restores the step and its hint timer. The API stop and paused-card stop stay immediate |
| **Sensitive-window auto pause** | Foreground title/process matching password, payment, banking, remote-desktop patterns pauses and hides the guide; resumes when you leave. `Ctrl+Alt+P` pauses anytime |
| **Explicit uploads, local capture & OCR** | Screen capture and OCR stay on your machine. Each next-step decision uploads one downscaled screenshot (1280 wide, JPEG q72) to the vision model route configured in DSH. A zoomed crop is uploaded only for a lower-confidence `bbox` re-check; a locating fallback uploads a screenshot too |
| **No API keys** | Uses the DSH host's model route and `attachments` service; the plugin never reads or stores credentials |

## Measured local costs (2560×1600 @150% DPI, Windows 11, zh-Hans OCR)

| Stage | Measured |
|---|---|
| Local remainder after a decision — change → capture diff → OCR → anchor match → draw (OCR path, older dev-demo with a stub decision) | **p50 222 ms · p90 252 ms** (3 transitions, 0.2.0-era; **not** the full live response time) |
| Foreground-crop OCR (2163×1353) | 126–131 ms |
| Full-screen OCR (2560×1600) | 326–392 ms |
| Screen capture (GDI BitBlt, virtual desktop) | 24–35 ms |
| Change fingerprint (40×24 luminance diff) | 27–46 ms; **skipped after 2.5 s without input (≈0 ms)** |
| Aurora cursor render (304×304 at base 44; up to 558×558; 150% DPI) | base 44: p50 2.6 ms / frame (avg 2.7, p90 3.2); local radius sweep: 60 → 4.5 ms, 80 → 7.0 ms, 96 → 9.3 ms |
| Caption redraw | ~45 ms cold (first shadow), ~10–16 ms per new step, ~0.1 ms cached |
| JPEG for a live decision / fallback (1280 wide q72) | 90–100 ms |
| One next-step decision | One vision call on the configured model at every screen state — model and network dependent, **not included** in the local numbers above |

> **Response time:** the vision call is now part of every next step. The former planner-era target (p50 ≤ 0.8 s / p90 ≤ 1.5 s for an OCR-only transition) no longer describes the full path and is withdrawn. A thinking caption appears before every call ("正在看屏幕，想下一步" / "看到新界面，正在想下一步"). Pick a fast image-capable model via `provider` / `model` / `reasoningEffort` and use local OCR to keep the post-decision part short. After the decision the hint caption appears at once while local grounding runs. A boxed decision with confidence ≥ 0.85 is used directly; a lower-confidence box adds one zoomed re-check, and a vision fallback adds one locating call plus its re-check. A burst of loading animation does not start a new decision: the watcher waits until the screen has stayed quiet for `changeStableMs` (600 ms) after the last motion.

## Install

**Requirements**: Windows 10/11 x64 · DSH desktop (Cordis plugin system; verified on 0.3.0-rc.5) · Node ≥ 20.

1. Clone and install dependencies:

   `git clone https://github.com/wange-11/dsh-screen-guide.git`
   `cd dsh-screen-guide`
   `npm install`

2. Install local OCR support (once, ~1 minute, ~30 MB):

   `npm run setup:ocr`

   Creates a private venv at `~/.dsh-screen-guide/py` with the `winrt-Windows.Media.Ocr` bindings and uses **Windows built-in OCR** (offline, free).  
   Optional: without it the plugin still works, but every anchor then needs a vision-model locating pass (`bbox` or `fallback`), so steps take longer. You can also call `screen_guide_setup(action="install")` from chat.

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
- follow it — the guide looks again and decides the next single move as the screen changes;
- stall a few seconds and the hint gets more specific; wrong clicks get a gentle nudge;
- caption buttons 下一步 / 重来 / 停止 and hotkey `Ctrl+Alt+P` (pause/resume) are the controls; the native helper caption is the only guidance window.

### Tools exposed to the chat model

| Tool | Purpose |
|---|---|
| `screen_guide_start` | `{ task, app? }` — capture the screen → ask for one next step → ground & show it |
| `screen_guide_status` | Step index (no total), current hint, paused state, think time and local latency p50/p90 |
| `screen_guide_control` | `{ action: next \| retry \| pause \| resume \| stop }` — next asks for a fresh step from the current screen; retry rethinks and replaces the current hint |
| `screen_guide_setup` | `{ action: check \| install }` — local OCR dependency check/install |

## Configuration

Edit the `config:` block of `dsh-screen-guide` in `cordis.patch.yml` (all keys optional):

| Key | Default | Meaning |
|---|---|---|
| `provider` / `model` | `""` | Empty = follow DSH default model; or pin a faster vision model |
| `reasoningEffort` | `low` | Effort for the next-step decision / locating fallback / zoomed refine; `low` is fastest |
| `thinkTimeoutMs` | `45000` | Timeout for one next-step decision (5000–180000) |
| `watchIntervalMs` | `140` | Change-detection poll interval |
| `changeThreshold` | `0.006` | Luminance delta that triggers a fresh look at the screen |
| `settleMs` / `retrySettleMs` | `120` / `220` | Settle wait after change / retry gap when nothing was found |
| `changeStableMs` | `600` | How long the screen must stay quiet after motion before a screen-change decision starts (0–5000); loading motion resets the wait instead of spawning repeated decisions |
| `suppressMs` | `320` | Ignore change detection right after our own overlay updates (both overlay windows are capture-excluded too) |
| `idleSkipMs` | `2500` | Skip screen reads while the user has been idle this long |
| `idleProbeMs` | `1500` | While idle, still re-check the screen this often (catches input-free changes) |
| `escalateMs` / `escalate2Ms` | `6000` / `14000` | Hint escalation times |
| `pauseHotkey` | `Ctrl+Alt+P` | Global pause/resume hotkey |
| `fallbackToVision` | `true` | When text matching and a decision's `bbox` do not give an anchor, let the vision model locate it |
| `accent` | `#ff5a1f` | Starting hue of cursor & caption accent |
| `ringRadius` | `44` | Baseline cursor halo radius in logical px (clamped 24–96). Bbox anchors are fitted to the target; point-only anchors use this value |
| `ocr.enabled` / `ocr.pythonPath` | `true` / `""` | Local OCR switch / explicit Python |
| `sensitivePatterns` | password, payment, bank… | Window keywords that pause the guide |

The planner-era keys `planMaxSteps`, `advanceThreshold`, `autoAdvance` and `planTimeoutMs` have been removed. A subset of settings can still be changed live via `PUT /dsh-screen-guide/settings` (Origin + Content-Type checked, whitelisted keys).

Environment: `SSG_DATA_DIR` (data dir, default `~/.dsh-screen-guide`), `SSG_PYTHON` (explicit Python).

## How it works

```
DSH host process (Cordis plugin, lib/)
  index.js   tools + routes
  engine.js  GuideEngine state machine
     start : caption → capture → THINK once from this screenshot → only this next step
     watch : every 140 ms ask helper "did the screen change?"
     change: settle → capture → THINK again with the new screenshot and short history
             → OCR-ground anchor text (crop → full) → else confidence ≥ .85 box directly
             → else zoom-refine a lower-confidence box → else vision fallback → draw cursor + caption
     verify: click-step target hit → 380 ms → fresh screenshot → THINK again
  text.js anchor matching · prompts.js live decision/fallback prompts + JSON repair
  vision-refine.js 3× crop re-box · cursor-size.js bbox → ring radius · llm.js host vision access
        │ JSON-lines over stdio                          │ HTTP /dsh-screen-guide/*
  helper/ (Node + koffi, no compiler needed)
     capture.js  virtual-desktop BitBlt + 40×24 fingerprint + idle fast path
     cursor.js   GuideCursor: aurora conic ring, glint, ripples, sparkles
     caption.js  CaptionWindow: shadow card, 第 N 步 pill, keycaps, buttons
     index.js    command server, click polling, hotkey polling, foreground info
     ocr-client.js ─spawn─▶ ocr-worker.py (Windows.Media.Ocr via winrt, private venv)
```

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · latency budget & measurements: [`docs/LATENCY.md`](docs/LATENCY.md).

### Where the time goes

1. **One small question per screen state** — before every step the model gets the task, the latest screenshot and at most six earlier hints. It must answer with one next move (or `done` / `blocked`); a short answer is capped at 1,400 tokens. The answer is not a plan for later screens, which have not happened yet.
2. **Ground the answer locally** — when the answer names literal on-screen text, two-stage OCR finds it by containment + bigram Dice (tolerates spaced CJK, punctuation, single-char misreads) in 1–3 ms; the decision’s `bbox` filters candidates to labels near it. Without an OCR hit, a bbox whose declared `confidence` is at least 0.85 becomes the anchor directly and skips the extra call. A lower-confidence bbox seeds a 2–3× zoomed re-check on an adaptive 360–960×240–600 crop. Only a successful re-box becomes the anchor; a failed one is discarded and a separate full-frame locating vision call runs, if enabled.
3. **Two-stage OCR** — foreground window crop first (~130 ms), full screen only if needed (~330 ms).
4. **Idle skip with a heartbeat** — `GetLastInputInfo`; no input for 2.5 s → skip most screen reads, but still run one real diff every `idleProbeMs` (1.5 s), so an app that opens on its own is noticed.
5. **Own overlay never trips the detector** — both layered windows call `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` so the cursor and caption are absent from our own captures; after drawing, the current screen also becomes the diff baseline and changes are briefly suppressed.
6. **Precomputation** — cursor distance field, conic-angle table and arrow SDF masks are computed once per fitted radius (2.6 ms/frame p50 at the base radius); caption frames are cached per content and the soft shadow is cached per geometry.
7. **Warm-up** — the helper spawns the OCR worker on init, so the first OCR is not delayed by a cold start.
8. **Early feedback everywhere** — every live decision shows a thinking caption before the model call starts, and the decided hint appears at once while its anchor is still being located.

## Privacy & safety

- Cursor window is click-through (`WS_EX_TRANSPARENT`); caption is non-activating (`WS_EX_NOACTIVATE`); the plugin **never** synthesises clicks or keystrokes.
- Capture and OCR stay local. Every next-step decision uploads one downscaled screenshot (a 1280-wide JPEG) to the vision model route configured in DSH. A decision's `bbox` may trigger one zoomed crop upload; a locating fallback also uploads a screenshot. The prompt includes the task, window title/process, related installed app names and short hint history.
- `~/.dsh-screen-guide/guide.log` records events, timings and error codes only — never screen content — capped at 400 lines.
- Sensitive windows auto-pause; `Ctrl+Alt+P` pauses globally; in a running guide 停止 asks for confirmation; `screen_guide_control(stop)` ends immediately.

## Development

```bash
npm test                        # 77 unit tests (node --test)
npm run check                   # syntax + manifest file check
node scripts/smoke-helper.mjs   # helper end-to-end: capture / OCR / cursor / caption
node scripts/dev-demo.mjs       # real-screen dry run (live OCR anchors, stub decision, no API key needed)
npm run overlay                 # cursor + caption only, screenshots to out/
npm run setup:ocr               # install local OCR dependencies
```

## Limitations & roadmap

- **v0.2 is Windows 10/11 only**; macOS needs its own helper (protocol and host side are decoupled).
- Multi-monitor: capture covers the virtual desktop and cursor coordinates are virtual-screen; the caption docks on the primary monitor's work area.
- Each screen state adds one vision-model decision. On a slow model the response time is dominated by that call; the thinking caption appears immediately and a faster image-capable model can be pinned in config.
- Vision coordinates (0..1000) remain approximate — a decision `bbox` narrows OCR candidates and, at confidence 0.85 or above, is used directly without a re-check; lower-confidence boxes are zoom-checked and discarded if that fails. Confidence is the model's own estimate, not a measured accuracy guarantee. OCR grounding still depends on the decision naming visible text or giving a useful box.
- Step quality depends on the configured vision model; use one with image input (e.g. `deepseek-v4.1-flash`). There is no total step count: the guide stops when a fresh screenshot supports `done`, when it reports `blocked`, or when you stop it.
- Roadmap: optional input hooks for exact completion detection, replay/learning reports, voice narration, multi-monitor caption, marketplace listing.

## License

[MIT](LICENSE) © 2026 wange-11
