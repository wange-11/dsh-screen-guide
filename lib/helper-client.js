// Host-side client for the native helper process (helper/index.js).
// Newline-delimited JSON over stdio: requests carry an id, the helper pushes
// events (caption clicks, pause hotkey, ready) without one.

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'

export class HelperClient extends EventEmitter {
  constructor({ helperPath, log, env = process.env, readyTimeoutMs = 10000 }) {
    super()
    this.helperPath = helperPath
    this.log = log || { event() {} }
    this.env = env
    this.readyTimeoutMs = readyTimeoutMs
    this.child = null
    this.buf = ''
    this.seq = 0
    this.waiters = new Map()
    this.ready = null
    this.stopping = false
  }

  get alive() {
    return !!this.child && this.child.exitCode === null && !this.child.killed
  }

  ensureStarted() {
    // stop() retires this client for good. Without this guard, late calls from
    // an in-flight dispose retry can respawn a fresh helper after the shutdown
    // was sent, leaving an orphan child (and usually the DSH process) alive.
    if (this.stopping) return Promise.reject(new Error('native helper has been stopped'))
    if (this.alive) return this.ready || Promise.resolve()
    const env = { ...this.env }
    if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
    const child = spawn(process.execPath, [this.helperPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    })
    this.child = child
    this.buf = ''
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('native helper did not become ready in time')), this.readyTimeoutMs)
      const done = (ok, err) => {
        clearTimeout(timer)
        if (ok) resolve()
        else reject(err)
      }
      this._readyDone = done
    })
    this.ready.catch(() => {}) // observed by callers

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => this._onData(chunk))
    child.stderr.setEncoding('utf8')
    let errCount = 0
    child.stderr.on('data', (d) => {
      if (errCount++ > 40) return
      this.log.event('helper-stderr', { msg: String(d).slice(0, 300) })
    })
    child.on('error', (err) => this._onExit(err))
    child.on('exit', (code, signal) => this._onExit(new Error(`helper exited (code ${code}, signal ${signal})`)))
    return this.ready
  }

  _onData(chunk) {
    this.buf += chunk
    let nl
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl)
      this.buf = this.buf.slice(nl + 1)
      if (!line.trim()) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      if (msg.event) {
        if (msg.event === 'ready' && this._readyDone) {
          const done = this._readyDone
          this._readyDone = null
          done(true)
        }
        this.emit(msg.event, msg)
        this.emit('event', msg)
        continue
      }
      if (msg.id !== undefined && this.waiters.has(msg.id)) {
        const w = this.waiters.get(msg.id)
        this.waiters.delete(msg.id)
        clearTimeout(w.timer)
        w.resolve(msg)
      }
    }
  }

  _onExit(err) {
    const child = this.child
    this.child = null
    if (this._readyDone) {
      const done = this._readyDone
      this._readyDone = null
      done(false, err)
    }
    for (const w of this.waiters.values()) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    this.waiters.clear()
    if (child) this.emit('exit', err)
  }

  /** Send a request and resolve with the helper's response object. */
  async call(cmd, args = {}, timeoutMs = 30000) {
    await this.ensureStarted()
    if (this.stopping) throw new Error('native helper has been stopped')
    const child = this.child
    if (!child) throw new Error('native helper is not running')
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id)
        reject(new Error(`helper call timed out: ${cmd} (${timeoutMs}ms)`))
      }, timeoutMs)
      this.waiters.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n')
      } catch (err) {
        this.waiters.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  stop() {
    this.stopping = true
    const child = this.child
    if (!child) return
    try { child.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown' }) + '\n') } catch { /* ignore */ }
    const timer = setTimeout(() => {
      try { if (child.exitCode === null) child.kill() } catch { /* ignore */ }
    }, 600)
    timer.unref?.()
  }
}
