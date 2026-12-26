// dsh-screen-guide native helper (Windows).
//
// Long-lived child process of the DSH host plugin. Speaks newline-delimited
// JSON on stdin/stdout:
//   requests  { id, cmd, ...args }  ->  responses { id, ok, ... }
//   events    { event, ... }        ->  unsolicited pushes (caption clicks, hotkey)
//
// Owns everything that needs Win32: screen capture + change detection, the
// highlight ring, the key-hint caption window, foreground-window inspection,
// global hotkey polling and (through a Python child) Windows OCR.

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { ScreenCapturer, encodeFrameJpeg } from './capture.js'
import { GuideCursor } from './cursor.js'
import { CaptionWindow } from './caption.js'
import { pumpMessages, initDpi } from './windows.js'
import { OcrClient, defaultDataDir } from './ocr-client.js'
import * as w from './win32.js'

const VERSION = '0.1.0'

let capturer = null
let cursor = null
let caption = null
let ocrClient = null
let hotkeyVks = null
let hotkeyDown = false
let lastFrame = null
let pumpTimer = null
let hotkeyTimer = null
let clickTimer = null
let leftDown = false

const config = {
  dataDir: defaultDataDir(),
  pythonPath: '',
  ocr: true,
  accent: '#ff5a1f',
  ringRadius: 44,
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}
function emit(event, data = {}) {
  send({ event, ...data })
}
function note(msg) {
  process.stderr.write(`[helper] ${msg}\n`)
}

function cap() {
  if (!capturer) capturer = new ScreenCapturer()
  return capturer
}

function frameFilePath() {
  const dir = path.join(config.dataDir, 'frames')
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, `frame-${process.pid}.bgra`)
}

function getOcr() {
  if (!config.ocr) return null
  if (!ocrClient) {
    ocrClient = new OcrClient({ python: config.pythonPath, dataDir: config.dataDir })
  }
  return ocrClient
}

// ---------- foreground window ----------

function foreground() {
  try {
    const hwnd = w.GetForegroundWindow()
    if (!hwnd) return null
    let title = ''
    const len = w.GetWindowTextLengthW(hwnd)
    if (len > 0) {
      const buf = Buffer.alloc((len + 2) * 2)
      w.GetWindowTextW(hwnd, buf, len + 1)
      title = buf.toString('utf16le').replace(/\0+$/, '')
    }
    const pidOut = [0]
    w.GetWindowThreadProcessId(hwnd, pidOut)
    const pid = pidOut[0]
    let exe = ''
    const h = w.OpenProcess(0x1000, 0, pid)
    if (h) {
      try {
        const buf = Buffer.alloc(520 * 2)
        const sizePtr = w.koffi.alloc('uint32_t', 1)
        w.koffi.encode(sizePtr, 'uint32_t', 520)
        if (w.QueryFullProcessImageNameW(h, 0, buf, sizePtr)) {
          const n = w.koffi.decode(sizePtr, 'uint32_t')
          exe = buf.toString('utf16le', 0, Math.min(n, 519) * 2)
        }
      } finally {
        w.CloseHandle(h)
      }
    }
    const rect = { left: 0, top: 0, right: 0, bottom: 0 }
    w.GetWindowRect(hwnd, rect)
    return { hwnd: Number(hwnd), pid, title, exe, process: exe ? path.basename(exe) : '', rect }
  } catch (err) {
    note('foreground failed: ' + (err?.message || err))
    return null
  }
}

// ---------- hotkey ----------

const VK_NAMES = {
  ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10, win: 0x5b, meta: 0x5b,
  esc: 0x1b, escape: 0x1b, enter: 0x0d, return: 0x0d, space: 0x20, tab: 0x09,
}

function parseHotkey(keys) {
  const out = []
  for (const raw of String(keys || '').split('+')) {
    const t = raw.trim().toLowerCase()
    if (!t) continue
    if (VK_NAMES[t] !== undefined) { out.push(VK_NAMES[t]); continue }
    if (/^f([1-9]|1[0-2])$/.test(t)) { out.push(0x6f + Number(t.slice(1))); continue }
    if (/^[a-z]$/.test(t)) { out.push(t.toUpperCase().charCodeAt(0)); continue }
    if (/^[0-9]$/.test(t)) { out.push(t.charCodeAt(0)); continue }
    note('unknown hotkey token: ' + raw)
  }
  return out.length ? out : null
}

function pollHotkey() {
  if (!hotkeyVks) return
  let down = true
  for (const vk of hotkeyVks) {
    if ((w.GetAsyncKeyState(vk) & 0x8000) === 0) { down = false; break }
  }
  if (down && !hotkeyDown) emit('hotkey', { action: 'pause' })
  hotkeyDown = down
}

// ---------- global click polling ----------
// Polls the left mouse button (no hooks, no driver, safe with anti-cheat and
// antivirus) and reports clicks with their screen coordinates.

const VK_LBUTTON = 0x01
function pollClick() {
  const down = (w.GetAsyncKeyState(VK_LBUTTON) & 0x8000) !== 0
  if (down && !leftDown) {
    const pt = { x: 0, y: 0 }
    if (w.GetCursorPos(pt)) emit('click', { x: pt.x, y: pt.y, button: 'left' })
  }
  leftDown = down
}

// ---------- commands ----------

async function handle(req) {
  const cmd = req.cmd
  switch (cmd) {
    case 'ping':
      return { ok: true, pong: true, version: VERSION }

    case 'init': {
      const c = req.config || {}
      if (typeof c.dataDir === 'string' && c.dataDir) config.dataDir = c.dataDir
      if (typeof c.pythonPath === 'string') config.pythonPath = c.pythonPath
      if (typeof c.ocr === 'boolean') config.ocr = c.ocr
      if (typeof c.accent === 'string') config.accent = c.accent
      if (Number.isFinite(c.ringRadius)) config.ringRadius = c.ringRadius
      if (typeof c.pauseHotkey === 'string') {
        hotkeyVks = parseHotkey(c.pauseHotkey)
        hotkeyDown = true // require a fresh press
      }
      // Warm up the OCR worker (python + winrt import) in the background so the
      // first OCR after a screen change is not delayed by a cold start.
      if (config.ocr) getOcr().info().catch(() => {})
      const m = cap().metrics()
      return { ok: true, version: VERSION, dataDir: config.dataDir, scale: w.uiScale(), metrics: m, hotkeyVks }
    }

    case 'info': {
      const rect = { left: 0, top: 0, right: 0, bottom: 0 }
      w.SystemParametersInfoW(w.SPI_GETWORKAREA, 0, rect, 0)
      let ocr = null
      if (config.ocr) {
        try { ocr = await getOcr().info() } catch (err) { ocr = { ok: false, error: String(err?.message || err) } }
      }
      return { ok: true, version: VERSION, scale: w.uiScale(), metrics: cap().metrics(), workArea: rect, foreground: foreground(), ocr }
    }

    case 'foreground':
      return { ok: true, foreground: foreground() }

    case 'capture-diff': {
      // Idle fast-path: no user input for a while -> the screen almost certainly
      // has not changed, so skip the 30 ms screen read entirely.
      if (req.idleSkipMs && !req.reset) {
        const idle = w.idleMs()
        if (idle > req.idleSkipMs) return { ok: true, changed: 0, idle: true, idleMs: idle, ms: 0 }
      }
      const r = cap().diff()
      // `reset: true` makes the current screen the new baseline (used right
      // after our own overlay/caption updates so they are not mistaken for
      // interface changes).
      return { ok: true, changed: req.reset ? 0 : r.changed, raw: r.changed, ms: r.ms, reset: !!req.reset }
    }

    case 'capture-frame': {
      const t0 = performance.now()
      const frame = cap().capture()
      const tCap = performance.now() - t0
      const file = frameFilePath()
      fs.writeFileSync(file, frame.bgra)
      lastFrame = { path: file, width: frame.width, height: frame.height, x: frame.x, y: frame.y }
      const out = { ok: true, path: file, width: frame.width, height: frame.height, x: frame.x, y: frame.y, ms: performance.now() - t0, captureMs: tCap }
      if (req.jpeg) {
        const t1 = performance.now()
        const enc = encodeFrameJpeg(frame.bgra, frame.width, frame.height, { maxWidth: req.maxWidth || 1280, quality: req.quality || 72 })
        out.jpeg = enc.jpeg.toString('base64')
        out.jpegWidth = enc.width
        out.jpegHeight = enc.height
        out.jpegMs = performance.now() - t1
      }
      return out
    }

    case 'ocr': {
      const client = getOcr()
      if (!client) return { ok: false, error: 'ocr disabled' }
      const target = req.path ? { path: req.path, width: req.width, height: req.height } : lastFrame
      if (!target) return { ok: false, error: 'no frame captured yet' }
      const t0 = performance.now()
      const crop = clampCrop(req.crop, target.width, target.height)
      if (crop) {
        // OCR only the region of interest: less pixels -> faster, less clutter.
        const raw = fs.readFileSync(target.path)
        const out = Buffer.allocUnsafe(crop.w * crop.h * 4)
        const rowBytes = crop.w * 4
        for (let row = 0; row < crop.h; row++) {
          const start = ((crop.y + row) * target.width + crop.x) * 4
          raw.copy(out, row * rowBytes, start, start + rowBytes)
        }
        const cropPath = target.path + `.crop.bgra`
        fs.writeFileSync(cropPath, out)
        const r = await client.ocr(cropPath, crop.w, crop.h)
        const { id: _drop, ...rest } = r
        return { ...rest, cropped: true, crop, totalMs: performance.now() - t0 }
      }
      const r = await client.ocr(target.path, target.width, target.height)
      const { id: _drop, ...rest } = r
      return { ...rest, totalMs: performance.now() - t0 }
    }

    case 'overlay-show': {
      if (!cursor) cursor = new GuideCursor({ radius: config.ringRadius, color: hexToRgb(config.accent) })
      cursor.show(Number(req.x), Number(req.y), { radius: req.radius, color: req.color ? hexToRgb(req.color) : undefined, emphasis: Number(req.emphasis) || 1 })
      return { ok: true }
    }

    case 'overlay-hide': {
      if (cursor) cursor.hide()
      return { ok: true }
    }

    case 'caption-show': {
      if (!caption) caption = new CaptionWindow({ onButton: (id) => emit('caption-click', { id }) })
      caption.set({ accent: config.accent, ...(req.state || {}) })
      return { ok: true, w: caption.winW, h: caption.winH }
    }

    case 'caption-hide': {
      if (caption) caption.hide()
      return { ok: true }
    }

    case 'hotkey-set': {
      hotkeyVks = parseHotkey(req.keys)
      hotkeyDown = true
      return { ok: true, hotkeyVks }
    }

    case 'shutdown':
      setTimeout(() => cleanup(0), 20)
      return { ok: true, bye: true }

    default:
      return { ok: false, error: `unknown cmd: ${cmd}` }
  }
}

function clampCrop(crop, width, height) {
  if (!crop || !Number.isFinite(crop.w) || !Number.isFinite(crop.h)) return null
  const x = Math.max(0, Math.round(crop.x || 0))
  const y = Math.max(0, Math.round(crop.y || 0))
  const w = Math.min(width - x, Math.round(crop.w))
  const h = Math.min(height - y, Math.round(crop.h))
  if (w < 16 || h < 16) return null
  if (w >= width && h >= height) return null
  return { x, y, w, h }
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
  if (!m) return [255, 90, 31]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function cleanup(code = 0) {
  try { if (pumpTimer) clearInterval(pumpTimer) } catch {}
  try { if (hotkeyTimer) clearInterval(hotkeyTimer) } catch {}
  try { if (clickTimer) clearInterval(clickTimer) } catch {}
  try { caption?.destroy() } catch {}
  try { cursor?.destroy() } catch {}
  try { ocrClient?.dispose() } catch {}
  try { capturer?.dispose() } catch {}
  process.exit(code)
}

// ---------- bootstrap ----------

process.on('uncaughtException', (err) => {
  note('uncaught: ' + (err?.stack || err))
})
process.on('unhandledRejection', (err) => {
  note('unhandled rejection: ' + (err?.stack || err))
})

try {
  initDpi()
  pumpTimer = setInterval(() => { try { pumpMessages() } catch { /* ignore */ } }, 50)
  hotkeyTimer = setInterval(pollHotkey, 80)
  clickTimer = setInterval(pollClick, 25)
  pumpTimer.unref?.()
  hotkeyTimer.unref?.()
  clickTimer.unref?.()
  send({ event: 'ready', version: VERSION })
} catch (err) {
  note('bootstrap failed: ' + (err?.stack || err))
  process.exit(1)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let req
  try { req = JSON.parse(text) } catch { return }
  Promise.resolve()
    .then(() => handle(req))
    .then((resp) => { if (req.id !== undefined) send({ ...resp, id: req.id }) })
    .catch((err) => { if (req.id !== undefined) send({ ok: false, error: String(err?.message || err), id: req.id }) })
})
rl.on('close', () => cleanup(0))
