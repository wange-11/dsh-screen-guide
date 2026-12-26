// OCR worker client: spawns helper/ocr-worker.py (Windows OCR via winrt) and
// speaks JSON-lines with it. The helper only starts Python on first use.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const WORKER_PATH = path.join(HERE, 'ocr-worker.py')

export function defaultDataDir() {
  return process.env.SSG_DATA_DIR || path.join(os.homedir(), '.dsh-screen-guide')
}

export function venvPython(dir = defaultDataDir()) {
  return path.join(dir, 'py', 'Scripts', 'python.exe')
}

function exists(p) {
  try { return !!p && fs.existsSync(p) } catch { return false }
}

/** Pick a Python interpreter: explicit > SSG_PYTHON > plugin venv > DSH runtime > PATH. */
export function resolvePython(explicit, dir = defaultDataDir()) {
  for (const p of [explicit, process.env.SSG_PYTHON, venvPython(dir)]) {
    if (exists(p)) return p
  }
  const runtimes = path.join(os.homedir(), '.dsh', 'dsh-runtimes')
  try {
    for (const d of fs.readdirSync(runtimes)) {
      const p = path.join(runtimes, d, 'dependencies', 'python', 'python.exe')
      if (exists(p)) return p
    }
  } catch { /* not a DSH machine */ }
  return 'python'
}

export class OcrClient {
  constructor({ python = '', dataDir = defaultDataDir(), timeoutMs = 30000 } = {}) {
    this.python = resolvePython(python, dataDir)
    this.timeoutMs = timeoutMs
    this.child = null
    this.buf = ''
    this.seq = 0
    this.waiters = new Map()
    this.infoCache = null
    this.disposed = false
  }

  _spawn() {
    if (this.child) return
    this.child = spawn(this.python, [WORKER_PATH], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => {
      this.buf += chunk
      let nl
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        if (!line.trim()) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        const w = this.waiters.get(msg.id)
        if (w) {
          this.waiters.delete(msg.id)
          clearTimeout(w.timer)
          w.resolve(msg)
        }
      }
    })
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', () => { /* python warnings are not fatal */ })
    const fail = (err) => {
      const child = this.child
      this.child = null
      for (const w of this.waiters.values()) {
        clearTimeout(w.timer)
        w.resolve({ ok: false, error: `ocr worker exited: ${err?.message || err}` })
      }
      this.waiters.clear()
      if (child) { try { child.kill() } catch {} }
    }
    this.child.on('error', fail)
    this.child.on('exit', (code, signal) => { if (this.child) fail(`code ${code} signal ${signal}`) })
  }

  call(req, timeoutMs = this.timeoutMs) {
    if (this.disposed) return Promise.resolve({ ok: false, error: 'ocr client disposed' })
    this._spawn()
    const id = ++this.seq
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id)
        resolve({ ok: false, error: `ocr worker timeout after ${timeoutMs}ms` })
      }, timeoutMs)
      this.waiters.set(id, { resolve, timer })
      try {
        this.child.stdin.write(JSON.stringify({ id, ...req }) + '\n')
      } catch (err) {
        this.waiters.delete(id)
        clearTimeout(timer)
        resolve({ ok: false, error: String(err?.message || err) })
      }
    })
  }

  async info() {
    if (this.infoCache) return this.infoCache
    const r = await this.call({ cmd: 'info' }, 20000)
    this.infoCache = { ...r, python: this.python }
    return this.infoCache
  }

  /**
   * @param {{x:number,y:number,w:number,h:number}|null} crop  optional region of
   *   interest; the worker reads just those rows from the frame file.
   */
  async ocr(filePath, width, height, crop = null) {
    const req = { cmd: 'ocr', path: filePath, width, height }
    if (crop) req.crop = [crop.x, crop.y, crop.w, crop.h]
    return this.call(req, this.timeoutMs)
  }

  dispose() {
    this.disposed = true
    const child = this.child
    this.child = null
    if (child) {
      try { child.stdin.write(JSON.stringify({ id: 0, cmd: 'quit' }) + '\n') } catch {}
      setTimeout(() => { try { child.kill() } catch {} }, 300).unref?.()
    }
  }
}
