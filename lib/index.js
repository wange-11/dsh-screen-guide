// dsh-screen-guide — DSH (DeepSeek Harness) host plugin entry.
//
// Cordis plugin: `apply(ctx, config)` wires the GuideEngine, registers the
// agent tools, serves local HTTP routes for the UI pill and injects that pill
// into the DSH web UI. The heavy lifting (screen capture, overlay ring,
// caption window, OCR) lives in the native helper process (helper/index.js).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { normalizeConfig } from './config.js'
import { createLog } from './log.js'
import { dataDir, logFile, ensureDataDir, HELPER_PATH, PILL_PATH, SETUP_SCRIPT } from './paths.js'
import { HelperClient } from './helper-client.js'
import { VisionLLM } from './llm.js'
import { GuideEngine } from './engine.js'
import { createToolDefinitions } from './tools.js'
import { registerRoutes } from './routes.js'

export const name = 'dsh-screen-guide'
export const VERSION = '0.2.3'

const PILL_TAG = '/dsh-screen-guide/pill.js'
const PILL_INJECT = '(function(){try{var d=document.body||document.head||document.documentElement;if(!d)return;'
  + 'if(window.__dshScreenGuidePill)return;'
  + 'var s=document.createElement("script");s.src="/dsh-screen-guide/pill.js";s.onerror=function(){};d.appendChild(s)}catch(e){}})()'

export function apply(root, config = {}) {
  const ctx = root
  const cfg = normalizeConfig(config)

  // DSH can hot-reapply an in-place plugin update without emitting the old
  // context's dispose event. Retire the previous screen-guide instance once so
  // its helper child, timers and routes cannot leak across reloads.
  const LIFECYCLE = Symbol.for('dsh-screen-guide.lifecycle')
  try {
    const previous = globalThis[LIFECYCLE]
    if (typeof previous === 'function') previous()
  } catch { /* ignore */ }

  let log
  try {
    ensureDataDir()
    log = createLog(logFile())
  } catch {
    log = createLog(path.join(os.tmpdir(), 'dsh-screen-guide.log'))
  }

  const helper = new HelperClient({ helperPath: HELPER_PATH, log })
  const llm = new VisionLLM({ ctx, config: cfg, log })
  const engine = new GuideEngine({ ctx, config: cfg, log, helper, llm })
  const disposers = []
  let disposed = false

  // ---- OCR dependency helpers (used by screen_guide_setup) ----
  async function checkOcr() {
    try {
      const info = await helper.call('info', {}, 8000)
      const ocr = info && info.ocr
      return {
        ok: !!(ocr && ocr.ok),
        ocr: ocr ? { ok: !!ocr.ok, language: ocr.engineLanguage || null, languages: ocr.languages || [], python: ocr.python || null, error: ocr.error || null } : null,
        dataDir: dataDir(),
        hint: ocr && ocr.ok ? 'OCR 已就绪，界面切换走本地匹配（约 0.3–0.6 秒）' : 'OCR 未就绪：可运行 npm run setup:ocr 或调用 screen_guide_setup(action="install")；未安装时自动改用视觉模型定位（较慢）',
      }
    } catch (err) {
      return { ok: false, error: String(err?.message || err).slice(0, 200) }
    }
  }

  function installOcr() {
    return new Promise((resolve) => {
      const env = { ...process.env }
      if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
      const child = spawn(process.execPath, [SETUP_SCRIPT], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env })
      let out = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      const timer = setTimeout(() => { try { child.kill() } catch {} }, 220000)
      child.on('exit', async (code) => {
        clearTimeout(timer)
        const status = await checkOcr()
        resolve({ ok: code === 0 && status.ok, code, output: out.slice(-1200), status })
      })
      child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, error: String(err?.message || err) }) })
    })
  }

  async function health() {
    let info = null
    try { info = await helper.call('info', {}, 6000) } catch (err) { info = { ok: false, error: String(err?.message || err).slice(0, 160) } }
    const st = engine.status()
    return {
      ok: true,
      name,
      version: VERSION,
      state: st.state,
      helper: info ? { ok: !!info.ok, version: info.version || null, scale: info.scale || null, ocr: info.ocr ? { ok: !!info.ocr.ok, language: info.ocr.engineLanguage || null, python: info.ocr.python || null, error: info.ocr.error || null } : null, error: info.error || null } : null,
    }
  }

  // ---- agent tools ----
  let toolsRegistered = false
  const registerTools = (tctx) => {
    if (toolsRegistered || disposed) return
    let tools = null
    try {
      tools = tctx && typeof tctx.get === 'function' ? tctx.get('tools') : (tctx && tctx.tools)
      if (!tools && ctx && typeof ctx.get === 'function') tools = ctx.get('tools')
      if (!tools && ctx) tools = ctx.tools
    } catch { /* ignore */ }
    if (!tools || typeof tools.register !== 'function') return
    toolsRegistered = true
    for (const def of createToolDefinitions({ engine, config: cfg, log, checkOcr, installOcr })) {
      try {
        const d = tools.register(def)
        if (typeof d === 'function') disposers.push(d)
      } catch (err) {
        log.event('tool-register-error', { tool: def.name, err: String(err?.message || err).slice(0, 160) })
      }
    }
    log.event('tools-registered')
  }
  registerTools(ctx)
  if (!toolsRegistered && ctx && typeof ctx.inject === 'function') {
    try { ctx.inject(['tools'], (tctx) => registerTools(tctx)) } catch { /* ignore */ }
  }

  // ---- HTTP routes + UI pill ----
  if (ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (wctx) => {
        if (disposed) return
        try {
          const ws = wctx && (wctx.webServer || (typeof wctx.get === 'function' ? wctx.get('webServer') : null))
          if (!ws || typeof ws.register !== 'function') return
          const disposeRoutes = registerRoutes(ws, { engine, config: cfg, log, pillPath: PILL_PATH, health })
          disposers.push(disposeRoutes)
          log.event('routes-registered')
        } catch (err) {
          log.event('routes-error', { err: String(err?.message || err).slice(0, 160) })
        }
      })
    } catch { /* ignore */ }
  }

  if (ctx && typeof ctx.on === 'function') {
    try {
      const off = ctx.on('webserver/index-inject', (table) => {
        try {
          if (!Array.isArray(table)) return
          for (const row of table) {
            if (!row) continue
            if (row.kind === 'script' && typeof row.text === 'string' && row.text.includes(PILL_TAG)) return
          }
          table.push({ kind: 'script', placement: 'body', text: PILL_INJECT })
        } catch { /* never break the host */ }
      })
      if (typeof off === 'function') disposers.push(off)
    } catch { /* ignore */ }
  }

  // ---- lifecycle ----
  const cleanup = () => {
    if (disposed) return
    disposed = true
    log.event('cleanup', { guideId: engine.status().guideId, state: engine.status().state })
    try { if (globalThis[LIFECYCLE] === cleanup) globalThis[LIFECYCLE] = undefined } catch { /* ignore */ }
    let disposing = null
    try { disposing = engine.dispose() } catch { /* ignore */ }
    for (const d of disposers.reverse()) { try { d && d() } catch { /* ignore */ } }
    disposers.length = 0
    // Hide the last caption while the helper is still alive, then stop it.
    // Route/tool/listener disposers above stay synchronous so a fresh apply
    // can register its own routes immediately.
    if (disposing && typeof disposing.then === 'function') {
      disposing.catch(() => {}).then(() => { try { helper.stop() } catch { /* ignore */ } })
    } else {
      try { helper.stop() } catch { /* ignore */ }
    }
  }
  if (ctx && typeof ctx.on === 'function') {
    try { ctx.on('dispose', cleanup) } catch { /* ignore */ }
  }

  try { globalThis[LIFECYCLE] = cleanup } catch { /* ignore */ }
  log.event('apply', { profile: process.env.DSH_PROFILE || null, dataDir: dataDir(), version: VERSION })
  return cleanup
}

export default { name, apply }
