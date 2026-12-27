// Local HTTP routes served by the DSH host webServer:
//   GET  /dsh-screen-guide/status    — engine snapshot (used by the UI pill)
//   POST /dsh-screen-guide/control   — { action } next|retry|pause|resume|stop
//   GET  /dsh-screen-guide/settings  — current settings
//   PUT  /dsh-screen-guide/settings  — update whitelisted settings
//   GET  /dsh-screen-guide/health    — liveness + helper/ocr info
//   GET  /dsh-screen-guide/pill.js   — injected status pill script

import fs from 'node:fs'

const SETTINGS_WRITABLE = new Set(['accent', 'ringRadius', 'autoAdvance', 'fallbackToVision', 'escalateMs', 'escalate2Ms', 'pauseHotkey', 'changeThreshold'])

function sendJson(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

async function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) { reject(new Error('invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

function writeAllowed(req) {
  const origin = String(req.headers.origin || '')
  if (!origin) return true // same-origin fetches may omit Origin
  return /^(dsh-app:\/\/|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|file:\/\/)/i.test(origin)
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function registerRoutes(webServer, { engine, config, log, pillPath, health }) {
  const disposers = []
  const reg = (path, handler) => {
    const route = { kind: 'exact', path, handler }
    try {
      const d = webServer.register(route)
      if (typeof d === 'function') disposers.push(d)
    } catch (err) {
      // DSH's live plugin reload can re-apply this module without firing the
      // previous context's dispose hook. The old route still points at a stale
      // engine; remove only our exact route from the host's route table, then
      // register the fresh handler. No private API is used on a normal start.
      if (/duplicate exact route/i.test(String(err?.message || err)) && webServer.exact && typeof webServer.exact.delete === 'function' && webServer.exact.has(path)) {
        try {
          webServer.exact.delete(path)
          const d = webServer.register(route)
          if (typeof d === 'function') disposers.push(d)
          log.event('route-replaced', { path })
        } catch (err2) {
          log.event('route-error', { path, err: String(err2?.message || err2).slice(0, 160) })
        }
      } else {
        log.event('route-error', { path, err: String(err?.message || err).slice(0, 160) })
      }
    }
  }

  reg('/dsh-screen-guide/status', async (req, res) => {
    try { sendJson(res, { ok: true, ...engine.status() }) }
    catch (err) { sendJson(res, { ok: false, error: String(err?.message || err) }, 500) }
  })

  reg('/dsh-screen-guide/health', async (req, res) => {
    try { sendJson(res, await health()) }
    catch (err) { sendJson(res, { ok: false, error: String(err?.message || err) }, 500) }
  })

  reg('/dsh-screen-guide/control', async (req, res) => {
    try {
      const method = String(req.method || 'GET').toUpperCase()
      if (method !== 'POST') return sendJson(res, { ok: false, error: 'POST only' }, 405)
      if (!writeAllowed(req)) return sendJson(res, { ok: false, error: 'Forbidden' }, 403)
      const body = await readJsonBody(req)
      const action = String(body.action || '')
      if (!['next', 'retry', 'pause', 'resume', 'stop'].includes(action)) return sendJson(res, { ok: false, error: 'unknown action' }, 400)
      const result = await engine.control(action, { source: 'http' })
      sendJson(res, { ok: true, result })
    } catch (err) {
      sendJson(res, { ok: false, error: String(err?.message || err) }, 400)
    }
  })

  reg('/dsh-screen-guide/settings', async (req, res) => {
    try {
      const method = String(req.method || 'GET').toUpperCase()
      if (method === 'GET') {
        return sendJson(res, { ok: true, settings: publicSettings(config) })
      }
      if (method === 'PUT' || method === 'POST') {
        if (!writeAllowed(req)) return sendJson(res, { ok: false, error: 'Forbidden' }, 403)
        const ct = String(req.headers['content-type'] || '')
        if (!ct.includes('application/json')) return sendJson(res, { ok: false, error: 'application/json required' }, 415)
        const body = await readJsonBody(req)
        const applied = {}
        const rejected = []
        for (const [k, v] of Object.entries(body || {})) {
          if (!SETTINGS_WRITABLE.has(k)) { rejected.push(k); continue }
          const ok = applySetting(config, k, v)
          if (ok) applied[k] = config[k]
          else rejected.push(k)
        }
        log.event('settings', { applied: Object.keys(applied), rejected })
        sendJson(res, { ok: true, applied, rejected, settings: publicSettings(config) })
        return
      }
      sendJson(res, { ok: false, error: 'method not allowed' }, 405)
    } catch (err) {
      sendJson(res, { ok: false, error: String(err?.message || err) }, 400)
    }
  })

  reg('/dsh-screen-guide/pill.js', async (req, res) => {
    try {
      const body = fs.readFileSync(pillPath, 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(body)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('pill not found')
    }
  })

  return () => { for (const d of disposers) { try { d && d() } catch { /* ignore */ } } }
}

export function publicSettings(config) {
  return {
    accent: config.accent,
    ringRadius: config.ringRadius,
    autoAdvance: config.autoAdvance,
    fallbackToVision: config.fallbackToVision,
    escalateMs: config.escalateMs,
    escalate2Ms: config.escalate2Ms,
    pauseHotkey: config.pauseHotkey,
    changeThreshold: config.changeThreshold,
    provider: config.provider,
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    ocrEnabled: !!(config.ocr && config.ocr.enabled),
  }
}

function applySetting(config, key, value) {
  switch (key) {
    case 'accent':
      if (typeof value === 'string' && hexToRgb(value)) { config.accent = value.toLowerCase(); return true }
      return false
    case 'ringRadius': {
      const n = Number(value)
      if (Number.isFinite(n) && n >= 24 && n <= 96) { config.ringRadius = Math.round(n); return true }
      return false
    }
    case 'autoAdvance':
    case 'fallbackToVision':
      if (typeof value === 'boolean') { config[key] = value; return true }
      return false
    case 'escalateMs':
    case 'escalate2Ms': {
      const n = Number(value)
      if (Number.isFinite(n) && n >= 1500 && n <= 300000) { config[key] = Math.round(n); return true }
      return false
    }
    case 'pauseHotkey':
      if (typeof value === 'string' && /^[A-Za-z0-9+\s]{2,40}$/.test(value)) { config.pauseHotkey = value.trim(); return true }
      return false
    case 'changeThreshold': {
      const n = Number(value)
      if (Number.isFinite(n) && n >= 0.002 && n <= 0.5) { config.changeThreshold = n; return true }
      return false
    }
    default:
      return false
  }
}
