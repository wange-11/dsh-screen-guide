# Changelog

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
