// GuideEngine — the state machine behind guided teaching.
//
// Latency design (see docs/LATENCY.md):
//   • The vision model runs only twice per task at most: once to PLAN the
//     steps, and as a FALLBACK when local matching fails.
//   • Every interface change is handled locally: capture → OCR → anchor match
//     → draw ring + caption. Typical budget ~0.3–0.6 s end to end.
//   • While a step is shown, the watch loop polls a cheap 40×24 fingerprint.
//     A click on a highlighted click-step target (polled by the helper)
//     triggers a verification pass so small-diff click results (checkboxes)
//     also advance. Clicks inside type/key/scroll/wait/read steps only focus
//     the field; those steps advance from real screen changes instead.
//
// Teaching rules: hints escalate in three levels when the user stalls, a wrong
// click gets a gentle correction, and the plugin never clicks or types for the
// user — it only draws and suggests.

import { findAnchor, offsetLines } from './text.js'
import {
  PLANNER_SYSTEM, FALLBACK_SYSTEM, buildPlannerPrompt, buildFallbackPrompt,
  buildVisionRefinePrompt, parseJsonLoose, normalizePlan, normalizeFallback,
} from './prompts.js'
import { cropAndZoomJpeg } from './vision-refine.js'
import { cursorRadiusFor } from './cursor-size.js'
import { dataDir } from './paths.js'
import { relatedInstalledApps } from './apps.js'

const nowMs = () => Date.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

function pct(list, p) {
  if (!list.length) return null
  const arr = [...list].sort((a, b) => a - b)
  const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1))
  return Math.round(arr[idx] * 10) / 10
}

function freshState(guideId, task, app) {
  return {
    state: 'idle',
    guideId,
    task,
    app: app || '',
    done: '',
    steps: [],
    stepIndex: -1,
    hintLevel: 1,
    paused: false,
    pauseReason: '',
    anchor: null,
    stepStartedAt: 0,
    startedAt: nowMs(),
    lastChangeAt: 0,
    frame: null,
    foreground: null,
    ocrOk: null,
    planMs: 0,
    transitions: [],
    wrongClicks: 0,
    error: '',
    summary: null,
  }
}

export class GuideEngine {
  constructor({ ctx, config, log, helper, llm, clock = {} }) {
    this.ctx = ctx
    this.config = config
    this.log = log || { event() {} }
    this.helper = helper
    this.llm = llm
    this.clock = { now: clock.now || nowMs }
    this.s = freshState(0, '', '')
    this._guideSeq = 0
    this._watchTimer = null
    this._esc1 = null
    this._esc2 = null
    this._autoHideTimer = null
    this._sensitiveTimer = null
    this._watchBusy = false
    this._changeBusy = false
    this._changePending = null
    this._verifyTimer = null
    this._ignoreClickUntil = 0
    this._lastWrongHintAt = 0
    this._lastSensitiveCheck = 0
    this._lastIdleProbeAt = 0
    this._listenersBound = false
    this._stopConfirm = false
    this._mutating = 0
    this._suppressUntil = 0
    this._uiScale = 1
  }

  _bindHelperEvents() {
    if (this._listenersBound || !this.helper || typeof this.helper.on !== 'function') return
    this._listenersBound = true
    this.helper.on('caption-click', (msg) => {
      this._ignoreClickUntil = nowMs() + 300
      const id = msg && msg.id
      let pending
      if (id === 'next') pending = this.control('next', { source: 'caption:next' })
      else if (id === 'retry') pending = this.control('retry', { source: 'caption:retry' })
      else if (id === 'stop' || id === 'close') pending = this._requestCaptionStop(id)
      else if (id === 'resume') pending = this.control('resume', { source: 'caption:resume' })
      else if (id === 'stay') pending = this._cancelStopConfirm()
      if (pending && typeof pending.catch === 'function') pending.catch((err) => this.log.event('control-error', { err: String(err?.message || err).slice(0, 160) }))
    })
    this.helper.on('hotkey', (msg) => {
      if (msg && msg.action === 'pause') {
        const pending = this.control(this.s.paused ? 'resume' : 'pause', { source: 'hotkey' })
        if (pending && typeof pending.catch === 'function') pending.catch((err) => this.log.event('control-error', { err: String(err?.message || err).slice(0, 160) }))
      }
    })
    this.helper.on('click', (msg) => {
      this._onGlobalClick(msg).catch((err) => this.log.event('click-error', { err: String(err?.message || err) }))
    })
  }

  // ---------------------------------------------------------------- helpers

  _cfg() {
    return this.config
  }

  async _call(cmd, args, timeoutMs = 15000) {
    return this.helper.call(cmd, args || {}, timeoutMs)
  }

  /**
   * Re-baseline the change detector: whatever is on screen right now (our own
   * ring/caption included) becomes the reference for future diffs. Without
   * this, drawing the overlay would look like the user's interface changed.
   */
  async _resetBaseline() {
    this._suppressUntil = nowMs() + (this._cfg().suppressMs || 0)
    try { await this._call('capture-diff', { reset: true }, 4000) } catch { /* ignore */ }
  }

  async _caption(state) {
    this._mutating += 1
    try {
      if (state && state.mode !== 'hidden') await this._call('caption-show', { state })
      else await this._call('caption-hide')
    } catch (err) {
      this.log.event('caption-error', { err: String(err?.message || err).slice(0, 160) })
    } finally {
      this._mutating -= 1
    }
    await this._resetBaseline()
  }

  _cursorRadius(anchor) {
    // `rect` is in physical pixels; hint geometry is expressed in logical px.
    return cursorRadiusFor(anchor, { baseRadius: this._cfg().ringRadius, scale: this._uiScale })
  }

  async _ringShow(x, y, extra = {}, anchor = null) {
    this._mutating += 1
    try {
      // Fit the halo to the anchor box (falling back to ringRadius for a
      // point-only anchor). All callers pass the anchor they are drawing.
      const radius = anchor ? this._cursorRadius(anchor) : this._cfg().ringRadius
      await this._call('overlay-show', { x, y, radius, color: this._cfg().accent, ...extra })
    } catch (err) {
      this.log.event('ring-error', { err: String(err?.message || err).slice(0, 160) })
    } finally {
      this._mutating -= 1
    }
    await this._resetBaseline()
  }

  async _ringHide() {
    this._mutating += 1
    try { await this._call('overlay-hide') } catch { /* ignore */ } finally { this._mutating -= 1 }
    await this._resetBaseline()
  }

  async _foreground() {
    try {
      const r = await this._call('foreground', {}, 4000)
      if (r && r.foreground) {
        this.s.foreground = r.foreground
        return r.foreground
      }
    } catch { /* ignore */ }
    return this.s.foreground || null
  }

  _setFrame(frame) {
    if (!frame) return
    this.s.frame = {
      path: frame.path,
      width: frame.width,
      height: frame.height,
      x: frame.x || 0,
      y: frame.y || 0,
      jpeg: frame.jpeg || null,
      jpegWidth: frame.jpegWidth || 0,
      jpegHeight: frame.jpegHeight || 0,
    }
  }

  _cropFromForeground(fg, frame) {
    if (!fg || !fg.rect || !frame) return null
    const r = fg.rect
    const x = Math.max(0, Math.round(r.left - (frame.x || 0)))
    const y = Math.max(0, Math.round(r.top - (frame.y || 0)))
    const w = Math.min(frame.width - x, Math.round(r.right - r.left))
    const h = Math.min(frame.height - y, Math.round(r.bottom - r.top))
    if (w < 160 || h < 80) return null
    if (w * h > frame.width * frame.height * 0.88) return null
    return { x, y, w, h }
  }

  async _ocr(frame, crop) {
    if (!this._cfg().ocr.enabled) return { ok: false, lines: [], ms: 0, error: 'ocr disabled' }
    try {
      const args = { path: frame.path, width: frame.width, height: frame.height }
      if (crop) args.crop = crop
      const r = await this._call('ocr', args, 20000)
      if (!r || !r.ok) return { ok: false, lines: [], ms: r?.ms || 0, error: r?.error || 'ocr failed' }
      let lines = r.lines || []
      if (crop && r.cropped) lines = offsetLines(lines, crop.x, crop.y)
      this.s.ocrOk = true
      return { ok: true, lines, ms: r.ms || 0 }
    } catch (err) {
      this.s.ocrOk = false
      return { ok: false, lines: [], ms: 0, error: String(err?.message || err).slice(0, 160) }
    }
  }

  /**
   * Two-stage OCR: try the foreground window crop first (faster, less clutter);
   * if `evaluate(lines)` finds nothing there, fall back to the full frame.
   * Returns { res, lines, ms, ok, cropped }.
   */
  async _ocrTwoStage(frame, fg, evaluate) {
    const crop = this._cropFromForeground(fg, frame)
    let ms = 0
    if (crop) {
      const a = await this._ocr(frame, crop)
      ms += a.ms || 0
      if (a.ok && a.lines.length) {
        const res = evaluate(a.lines)
        if (res) return { res, lines: a.lines, ms, ok: true, cropped: true }
      }
    }
    const b = await this._ocr(frame, null)
    ms += b.ms || 0
    const res = b.ok ? evaluate(b.lines) : null
    return { res, lines: b.lines, ms, ok: b.ok, cropped: false, error: b.error }
  }

  /**
   * Second, zoomed vision pass. A first-pass point can drift on a row of small
   * icons; re-boxing the target on a 3x crop gives the ring the real centre and
   * gives hit-testing the real control edges. Return null to keep the first pass.
   */
  async _refineVisionAnchor(step, frame, anchor, level = 1) {
    const jw = Number(frame.jpegWidth) || 0
    const jh = Number(frame.jpegHeight) || 0
    if (!frame.jpeg || !jw || !jh || !frame.width || !frame.height) return null
    const fx = frame.x || 0
    const fy = frame.y || 0
    const crop = cropAndZoomJpeg(frame.jpeg, {
      frameWidth: frame.width,
      frameHeight: frame.height,
      centerX: anchor.x - fx,
      centerY: anchor.y - fy,
    }, { zoom: 3, cropWidth: 360, cropHeight: 240, quality: 85 })
    const cjx = (anchor.x - fx) / frame.width * jw
    const cjy = (anchor.y - fy) / frame.height * jh
    const previous = {
      x: Math.max(0, Math.min(1000, Math.round((cjx - crop.crop.x) / crop.crop.w * 1000))),
      y: Math.max(0, Math.min(1000, Math.round((cjy - crop.crop.y) / crop.crop.h * 1000))),
    }
    const res = await this.llm.ask({
      system: FALLBACK_SYSTEM,
      prompt: buildVisionRefinePrompt({ step, level, zoom: crop.zoom, previous }),
      jpegBase64: crop.jpeg,
      maxTokens: 800,
      temperature: 0,
      timeoutMs: this._cfg().visionTimeoutMs,
      tag: 'refine',
    })
    const parsed = normalizeFallback(parseJsonLoose(res.text), {
      frameWidth: crop.crop.w,
      frameHeight: crop.crop.h,
      offsetX: crop.crop.x,
      offsetY: crop.crop.y,
    })
    if (!parsed.found) return null
    const sx = frame.width / jw
    const sy = frame.height / jh
    const toX = (v) => Math.round(fx + v * sx)
    const toY = (v) => Math.round(fy + v * sy)
    let rect = null
    if (parsed.rect) {
      const x1 = toX(parsed.rect.x)
      const y1 = toY(parsed.rect.y)
      const x2 = Math.round(fx + (parsed.rect.x + parsed.rect.w) * sx)
      const y2 = Math.round(fy + (parsed.rect.y + parsed.rect.h) * sy)
      rect = { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) }
    }
    return { ...anchor, x: toX(parsed.x), y: toY(parsed.y), rect, score: parsed.confidence, text: parsed.label || anchor.text }
  }

  /** Resolve the anchor of a step on a frame: OCR first, vision fallback second. */
  async _resolveStep(step, { frame, fg, level = 1, ocrResult = null }) {
    const cfg = this._cfg()
    const t0 = this.clock.now()
    let ocrMs = 0
    let matchMs = 0
    let visionMs = 0
    let lines = null
    let ocrOk = false
    let anchor = null

    if (ocrResult) {
      lines = ocrResult.lines
      ocrMs = ocrResult.ms || 0
      ocrOk = !!ocrResult.ok
    } else if (step.anchor && step.anchor.text) {
      let m = null
      const o = await this._ocrTwoStage(frame, fg, (ls) => {
        const tm = this.clock.now()
        const hit = findAnchor(step.anchor, ls, { threshold: 0.6 })
        matchMs = this.clock.now() - tm
        if (hit) m = hit
        return hit
      })
      lines = o.lines
      ocrMs = o.ms || 0
      ocrOk = !!o.ok
      if (m) anchor = { x: m.x, y: m.y, rect: m.rect, score: Math.round(m.score * 100) / 100, text: m.text, source: 'ocr' }
    } else {
      ocrOk = this.s.ocrOk !== false
    }

    let source = 'ocr'
    if (!anchor && ocrOk && ocrResult && step.anchor && step.anchor.text) {
      const tm = this.clock.now()
      const m = findAnchor(step.anchor, lines, { threshold: 0.6 })
      matchMs = this.clock.now() - tm
      if (m) {
        anchor = { x: m.x, y: m.y, rect: m.rect, score: Math.round(m.score * 100) / 100, text: m.text, source: 'ocr' }
      }
    }

    let visionError = ''
    if (!anchor && cfg.fallbackToVision) {
      try {
        const tv = this.clock.now()
        let jpeg = frame.jpeg
        if (!jpeg) {
          const shot = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 15000)
          if (shot && shot.jpeg) {
            jpeg = shot.jpeg
            frame.jpeg = jpeg
            frame.jpegWidth = shot.jpegWidth
            frame.jpegHeight = shot.jpegHeight
          }
        }
        if (jpeg) {
          const res = await this.llm.ask({
            system: FALLBACK_SYSTEM,
            prompt: buildFallbackPrompt({ step, level }),
            jpegBase64: jpeg,
            maxTokens: 800,
            temperature: 0,
            timeoutMs: cfg.visionTimeoutMs,
            tag: 'fallback',
          })
          const parsed = normalizeFallback(parseJsonLoose(res.text), {
            frameWidth: frame.width,
            frameHeight: frame.height,
            offsetX: frame.x || 0,
            offsetY: frame.y || 0,
          })
          if (parsed.found) {
            anchor = { x: parsed.x, y: parsed.y, rect: parsed.rect || null, score: parsed.confidence, text: parsed.label || '', source: 'vision' }
            source = 'vision'
            this.log.event('vision-anchor', { x: parsed.x, y: parsed.y, boxed: parsed.boxed === true, rect: parsed.rect || null, score: Math.round(parsed.confidence * 100) / 100 })
            if (parsed.boxed) {
              try {
                const refined = await this._refineVisionAnchor(step, frame, anchor, level)
                if (refined) {
                  const before = anchor
                  anchor = refined
                  this.log.event('vision-refined', { fromX: before.x, fromY: before.y, x: refined.x, y: refined.y, rect: refined.rect || null, score: Math.round(refined.score * 100) / 100 })
                }
              } catch (err) {
                this.log.event('refine-error', { err: String(err?.message || err).slice(0, 160) })
              }
            }
          }
          visionMs = this.clock.now() - tv
        }
      } catch (err) {
        visionError = String(err?.message || err).slice(0, 160)
        this.log.event('fallback-error', { err: visionError })
      }
    }

    return {
      anchor,
      source,
      ocrOk,
      ocrMs: Math.round(ocrMs),
      matchMs: Math.round(matchMs),
      visionMs: Math.round(visionMs),
      totalMs: this.clock.now() - t0,
      visionError,
      linesCount: lines ? lines.length : 0,
    }
  }

  _currentStep() {
    return this.s.steps[this.s.stepIndex] || null
  }

  _captionFor(step, level) {
    const cfg = this._cfg()
    const total = this.s.steps.length
    const idx = this.s.stepIndex + 1
    const keys = []
    let keysLabel = ''
    if (cfg.caption.showKeys) {
      if (step.action === 'type' && step.typeText) {
        keysLabel = '输入'
        keys.push(step.typeText)
        for (const k of step.keys) keys.push(k)
      } else if (step.keys.length) {
        keysLabel = '按'
        keys.push(...step.keys)
      }
    }
    let title = step.hint
    let why = cfg.caption.showWhy ? step.why : ''
    if (level === 2) {
      why = step.expect ? `完成后：${step.expect}` : (step.why || step.fallback)
    } else if (level >= 3) {
      title = `目标：${step.goal}`
      why = [step.hint, step.fallback ? `位置：${step.fallback}` : '', step.expect ? `完成后：${step.expect}` : '']
        .filter(Boolean).join(' · ').slice(0, 140)
    }
    return {
      mode: 'hint',
      step: idx,
      total,
      title,
      why,
      keysLabel,
      keys,
      buttons: [
        { id: 'next', label: '下一步', primary: true },
        { id: 'retry', label: '重来' },
        { id: 'stop', label: '停止' },
      ],
    }
  }

  async _showStep(anchor, { level = 1, keepRing = false } = {}) {
    if (this._stopConfirm) return
    const step = this._currentStep()
    if (!step) return
    if (anchor) {
      this.s.anchor = anchor
      if (!keepRing || !this.s.paused) {
        await this._ringShow(anchor.x, anchor.y, { emphasis: level }, anchor)
      }
    }
    await this._caption(this._captionFor(step, level))
  }

  _clearEscalation() {
    if (this._esc1) { clearTimeout(this._esc1); this._esc1 = null }
    if (this._esc2) { clearTimeout(this._esc2); this._esc2 = null }
  }

  _clearTimers() {
    if (this._watchTimer) { clearInterval(this._watchTimer); this._watchTimer = null }
    this._clearEscalation()
    if (this._autoHideTimer) { clearTimeout(this._autoHideTimer); this._autoHideTimer = null }
    if (this._verifyTimer) { clearTimeout(this._verifyTimer); this._verifyTimer = null }
  }

  _scheduleEscalation() {
    const cfg = this._cfg()
    this._clearEscalation()
    const guideId = this.s.guideId
    const stepIndex = this.s.stepIndex
    const inStep = () => this.s.guideId === guideId && this.s.stepIndex === stepIndex
    this._esc1 = setTimeout(() => { if (inStep()) this._escalate(2).catch(() => {}) }, cfg.escalateMs)
    this._esc2 = setTimeout(() => { if (inStep()) this._escalate(3).catch(() => {}) }, cfg.escalate2Ms)
    this._esc1.unref?.()
    this._esc2.unref?.()
  }

  async _escalate(level) {
    if (this.s.state !== 'guiding' || this.s.paused || this._stopConfirm) return
    if (this.s.hintLevel >= level) return
    this.s.hintLevel = level
    this.log.event('escalate', { guideId: this.s.guideId, step: this.s.stepIndex + 1, level })
    if (this.s.anchor) await this._showStep(this.s.anchor, { level, keepRing: false })
    else await this._caption(this._captionFor(this._currentStep(), level))
  }

  // ---------------------------------------------------------------- start

  async start({ task, app } = {}) {
    const cfg = this._cfg()
    const text = String(task || '').trim()
    if (!text) return { ok: false, error: '缺少任务描述 task' }
    this._bindHelperEvents()
    await this._teardown({ silent: true })
    const guideId = ++this._guideSeq
    this.s = freshState(guideId, text.slice(0, 300), app ? String(app).slice(0, 80) : '')
    this.s.state = 'planning'
    this.s.startedAt = this.clock.now()
    this._uiScale = 1
    this.log.event('start', { guideId, task: this.s.task.slice(0, 80) })
    try {
      const initResult = await this._call('init', {
        config: {
          dataDir: dataDir(),
          pythonPath: cfg.ocr.pythonPath,
          ocr: cfg.ocr.enabled,
          accent: cfg.accent,
          ringRadius: cfg.ringRadius,
          pauseHotkey: cfg.pauseHotkey,
        },
      }, 20000)
      // The helper reports the Windows DPI factor when it initialises. Use
      // the same factor to turn the physical-pixel anchor rect into CSS px.
      const initScale = Number(initResult && initResult.scale)
      if (Number.isFinite(initScale) && initScale > 0) this._uiScale = initScale

      // 1) immediate feedback: the caption appears before any model call.
      await this._caption({ mode: 'thinking', title: '正在思考步骤', why: '先看一眼当前屏幕' })

      // 2) one capture serves the planner and the first OCR pass.
      const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 15000)
      this._setFrame(frame)
      const fg = await this._foreground()
      let installedApps = []
      try { installedApps = relatedInstalledApps(this.s.task, this.s.app) } catch {}

      // 3) plan
      const t0 = this.clock.now()
      const res = await this.llm.ask({
        system: PLANNER_SYSTEM,
        prompt: buildPlannerPrompt({ task: this.s.task, app: this.s.app, foreground: fg, installedApps }),
        jpegBase64: frame.jpeg,
        // planning up to 8 detailed steps plus internal reasoning needs more room than the visible JSON alone
        maxTokens: 3600,
        temperature: 0.1,
        timeoutMs: cfg.planTimeoutMs,
        tag: 'plan',
      })
      this.s.planMs = this.clock.now() - t0
      const plan = normalizePlan(parseJsonLoose(res.text), { maxSteps: cfg.planMaxSteps })
      this.log.event('plan', { guideId, ms: this.s.planMs, steps: plan.steps.length, app: plan.app })

      if (!plan.steps.length) {
        await this._finish('empty', plan.done || '当前界面看起来不需要额外操作', { silentRing: true })
        return { ok: true, guideId, steps: [], message: plan.done || '当前界面看起来已经完成，不需要额外步骤', planMs: this.s.planMs }
      }

      this.s.steps = plan.steps
      this.s.app = plan.app || this.s.app
      this.s.done = plan.done || ''
      this.s.state = 'guiding'
      this.s.stepIndex = 0
      this.s.stepStartedAt = this.clock.now()

      // 4) ground step 1 on the frame we already have (no extra capture).
      await this._caption({ mode: 'thinking', title: '正在定位第一步', why: '马上就好' })
      const grounded = await this._groundCurrent({ frame, fg, changeAt: this.clock.now(), level: 1, retries: 1 })
      this._startWatch()
      this._scheduleEscalation()

      return {
        ok: true,
        guideId,
        app: this.s.app,
        steps: this.s.steps.map((p) => ({ goal: p.goal, hint: p.hint, action: p.action, keys: p.keys })),
        current: this._currentPublic(),
        planMs: Math.round(this.s.planMs),
        ocr: this.s.ocrOk !== false,
        latency: this.s.transitions.at(-1) || null,
        grounded: !!this.s.anchor,
      }
    } catch (err) {
      this.s.state = 'error'
      this.s.error = String(err?.message || err).slice(0, 220)
      this.log.event('start-error', { guideId, err: this.s.error })
      await this._ringHide()
      await this._caption({ mode: 'done', title: '引导启动失败', why: this.s.error, buttons: [{ id: 'stop', label: '关闭', primary: true }] })
      return { ok: false, guideId, error: this.s.error }
    }
  }

  /**
   * Resolve + display the current step on `frame`. Retries once after
   * `retrySettleMs` when nothing was found (transition animations). Records a
   * latency transition when `changeAt` is given.
   */
  async _groundCurrent({ frame, fg, changeAt = null, level = 1, retries = 1, ocrResult = null }) {
    const step = this._currentStep()
    if (!step) return null
    let curFrame = frame
    let curFg = fg
    let curOcr = ocrResult
    let result = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        await sleep(this._cfg().retrySettleMs)
        try {
          const fresh = await this._call('capture-frame', {}, 12000)
          curFrame = { ...fresh, jpeg: null }
          this._setFrame(curFrame)
          curFg = await this._foreground()
          curOcr = null
        } catch { /* keep old frame */ }
      }
      result = await this._resolveStep(step, { frame: curFrame, fg: curFg, level, ocrResult: curOcr })
      if (result.anchor) break
      // If the user clicked "retry" with a stale OCR result, drop it next round.
      curOcr = null
    }

    const shownAt = this.clock.now()
    if (result.anchor) {
      await this._showStep(result.anchor, { level })
    } else {
      this.s.anchor = null
      await this._ringHide()
      await this._caption({
        mode: 'hint',
        step: this.s.stepIndex + 1,
        total: this.s.steps.length,
        title: '没找到这一步的位置',
        why: result.visionError ? `视觉定位失败：${result.visionError}` : '可以点「重来」再找一次，或直接告诉我你现在看到的界面',
        keysLabel: '',
        keys: [],
        buttons: [
          { id: 'retry', label: '重来', primary: true },
          { id: 'next', label: '下一步' },
          { id: 'stop', label: '停止' },
        ],
      })
    }

    if (changeAt != null) {
      const rec = {
        step: this.s.stepIndex + 1,
        source: result.source,
        totalMs: Math.round(shownAt - changeAt),
        ocrMs: result.ocrMs,
        matchMs: result.matchMs,
        visionMs: result.visionMs,
        at: shownAt,
      }
      this.s.transitions.push(rec)
      if (this.s.transitions.length > 60) this.s.transitions.shift()
      this.log.event('transition', rec)
    }
    return result
  }

  // ---------------------------------------------------------------- watch loop

  _startWatch() {
    const cfg = this._cfg()
    if (this._watchTimer) clearInterval(this._watchTimer)
    this._lastIdleProbeAt = 0
    this._watchTimer = setInterval(() => {
      this._watchTick().catch((err) => this.log.event('watch-error', { err: String(err?.message || err).slice(0, 160) }))
    }, cfg.watchIntervalMs)
    this._watchTimer.unref?.()
  }

  async _watchTick() {
    if (this.s.state !== 'guiding' || this._watchBusy || this._changeBusy || this._mutating > 0 || this._stopConfirm) return
    this._watchBusy = true
    try {
      const cfg = this._cfg()
      const startedAt = this.clock.now()
      // The idle fast-path saves CPU, but a screen can change with no user input
      // (app finishing a launch, a dialog appearing, another process acting).
      // Probe the actual screen every idleProbeMs even when the input is idle.
      const probe = !cfg.idleSkipMs || !cfg.idleProbeMs || startedAt - (this._lastIdleProbeAt || 0) >= cfg.idleProbeMs
      if (probe) this._lastIdleProbeAt = startedAt
      const r = await this._call('capture-diff', probe ? {} : { idleSkipMs: cfg.idleSkipMs }, 5000)
      const t = this.clock.now()
      // Sensitive-window guard runs on every tick (throttled), even while the
      // screen is changing — a password prompt usually appears *with* a change.
      if (t - this._lastSensitiveCheck > 800) {
        this._lastSensitiveCheck = t
        await this._checkSensitive()
        if (this.s.paused) return
      }
      if (r && Number.isFinite(r.changed) && r.changed >= this._cfg().changeThreshold) {
        if (t < this._suppressUntil || this._mutating > 0) {
          // Our own overlay is still settling: absorb it into the baseline.
          await this._call('capture-diff', { reset: true }, 4000).catch(() => {})
          return
        }
        this.s.lastChangeAt = t
        await this._handleChange({ changeAt: t, diff: r.changed })
      }
    } catch (err) {
      this.log.event('watch-tick-error', { err: String(err?.message || err).slice(0, 160) })
    } finally {
      this._watchBusy = false
    }
  }

  async _handleChange({ changeAt, diff }) {
    if (this.s.state !== 'guiding') return
    if (this.s.paused) return
    if (this._stopConfirm) return
    if (this._changeBusy) {
      this._changePending = { changeAt, diff }
      return
    }
    this._changeBusy = true
    const cfg = this._cfg()
    try {
      if (cfg.settleMs > 0) await sleep(cfg.settleMs)
      const frame = await this._call('capture-frame', {}, 12000)
      const fg = await this._foreground()
      this._setFrame(frame)
      const step = this._currentStep()
      if (!step || this.s.state !== 'guiding') return

      const nextStep = this.s.steps[this.s.stepIndex + 1] || null
      const curHasText = !!(step.anchor && step.anchor.text)
      const nextHasText = !!(nextStep && nextStep.anchor && nextStep.anchor.text)
      let ocr = { res: null, lines: [], ms: 0, ok: false }
      if (curHasText || nextHasText) {
        ocr = await this._ocrTwoStage(frame, fg, (ls) => {
          const cur = curHasText ? findAnchor(step.anchor, ls, { threshold: 0.5 }) : null
          const nxt = nextHasText ? findAnchor(nextStep.anchor, ls, { threshold: 0.72 }) : null
          return cur || nxt ? { curInfo: cur, nextInfo: nxt } : null
        })
      }
      const curInfo = (ocr.res && ocr.res.curInfo) || null
      const nextInfo = (ocr.res && ocr.res.nextInfo) || null
      const big = diff >= cfg.advanceThreshold

      const advance = !!(nextStep && ((nextInfo && (big || !curInfo)) || (big && !curInfo)))
      const finalDone = !nextStep && big && !curInfo

      if (advance) {
        this.s.stepIndex += 1
        this.s.stepStartedAt = this.clock.now()
        this.s.hintLevel = 1
        this._clearEscalation()
        this.s.anchor = null
        this.log.event('advance', { guideId: this.s.guideId, to: this.s.stepIndex + 1, diff: Math.round(diff * 1000) / 1000, by: nextInfo ? 'next-anchor' : 'screen-change' })
        await this._caption({ mode: 'thinking', title: '看到新界面，正在识别', why: '马上圈出下一步' })
        // Fast path: the next anchor was already found in this OCR pass.
        const fast = nextInfo
          ? { ok: true, lines: ocr.lines, ms: ocr.ms }
          : null
        await this._groundCurrent({ frame, fg, changeAt, level: 1, retries: 1, ocrResult: fast })
        this._scheduleEscalation()
      } else if (finalDone) {
        await this._finish('done', this.s.done || '看起来你已经完成了全部操作')
      } else if (big && !curInfo) {
        // Interface changed but we did not advance (e.g. a dialog opened):
        // re-ground the same step on the new screen.
        await this._caption({ mode: 'thinking', title: '界面变了，正在重新定位', why: '马上就好' })
        await this._groundCurrent({ frame, fg, changeAt, level: this.s.hintLevel, retries: 0, ocrResult: ocr.ok ? { ok: true, lines: ocr.lines, ms: ocr.ms } : null })
      } else if (curInfo) {
        const moved = !this.s.anchor || Math.hypot(curInfo.x - this.s.anchor.x, curInfo.y - this.s.anchor.y) > 12
        if (moved) {
          const movedAnchor = { x: curInfo.x, y: curInfo.y, rect: curInfo.rect, score: curInfo.score, text: curInfo.text, source: 'ocr' }
          this.s.anchor = movedAnchor
          if (!this.s.paused) await this._ringShow(movedAnchor.x, movedAnchor.y, { emphasis: this.s.hintLevel }, movedAnchor)
        }
      }
    } catch (err) {
      this.log.event('change-error', { err: String(err?.message || err).slice(0, 200) })
    } finally {
      this._changeBusy = false
      const pending = this._changePending
      this._changePending = null
      if (pending && this.s.state === 'guiding' && !this.s.paused && !this._stopConfirm) {
        this._handleChange(pending).catch(() => {})
      }
    }
  }

  async _checkSensitive() {
    if (this.s.state !== 'guiding') return
    const fg = await this._foreground()
    if (!fg) return
    const hay = `${fg.title || ''} ${fg.process || ''}`.toLowerCase()
    const hit = (this._cfg().sensitivePatterns || []).find((p) => p && hay.includes(String(p).toLowerCase()))
    if (hit && !this.s.paused) {
      this.log.event('sensitive-pause', { pattern: hit, process: fg.process })
      await this.control('pause', { reason: 'sensitive', pattern: hit, source: 'auto:sensitive' })
    } else if (!hit && this.s.paused && this.s.pauseReason === 'sensitive') {
      await this.control('resume', { source: 'auto:sensitive' })
    }
  }

  // ---------------------------------------------------------------- clicks

  _anchorHit(anchor, x, y) {
    if (!anchor) return false
    const r = anchor.rect
    const pad = 10
    if (r && x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad) return true
    const reach = Math.max(46, this._cfg().ringRadius * 1.25)
    return Math.hypot(x - anchor.x, y - anchor.y) <= reach
  }

  async _onGlobalClick(msg) {
    if (this.s.state !== 'guiding' || this.s.paused || this._stopConfirm) return
    if (this.clock.now() < this._ignoreClickUntil) return
    const x = Number(msg.x)
    const y = Number(msg.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const anchor = this.s.anchor
    if (!anchor) return
    if (this._anchorHit(anchor, x, y)) {
      // Only a click step treats a hit as evidence of progress. On type/key/
      // scroll/wait/read steps the user often clicks a field first just to
      // focus it — that click must never count as finishing the step.
      const hitStep = this._currentStep()
      if (!hitStep || hitStep.action !== 'click') return
      // Likely progress: verify shortly after the click settles.
      if (this._verifyTimer) clearTimeout(this._verifyTimer)
      this._verifyTimer = setTimeout(() => {
        this._verifyAfterClick().catch((err) => this.log.event('verify-error', { err: String(err?.message || err).slice(0, 160) }))
      }, 380)
      this._verifyTimer.unref?.()
    } else {
      const t = this.clock.now()
      this.s.wrongClicks += 1
      if (t - this._lastWrongHintAt < 4500) return
      this._lastWrongHintAt = t
      this.log.event('wrong-click', { guideId: this.s.guideId, step: this.s.stepIndex + 1, x, y, anchorX: anchor.x, anchorY: anchor.y, rect: anchor.rect || null, distance: Math.round(Math.hypot(x - anchor.x, y - anchor.y)) })
      const step = this._currentStep()
      if (!step) return
      const base = this._captionFor(step, this.s.hintLevel)
      base.why = '这里不是目标位置，看看圈出来的地方再试一次'
      await this._caption(base)
      if (this.s.anchor) await this._ringShow(this.s.anchor.x, this.s.anchor.y, { emphasis: 2 }, this.s.anchor)
    }
  }

  async _verifyAfterClick() {
    if (this.s.state !== 'guiding' || this.s.paused || this._changeBusy || this._stopConfirm) return
    const cfg = this._cfg()
    const step = this._currentStep()
    if (!step) return
    // The step can change between arming the timer and this check.
    if (step.action !== 'click') return
    const frame = await this._call('capture-frame', {}, 12000)
    const fg = await this._foreground()
    this._setFrame(frame)
    const nextStep = this.s.steps[this.s.stepIndex + 1] || null
    const curHasText = !!(step.anchor && step.anchor.text)
    const nextHasText = !!(nextStep && nextStep.anchor && nextStep.anchor.text)
    const ocr = curHasText || nextHasText
      ? await this._ocrTwoStage(frame, fg, (ls) => {
        const cur = curHasText ? findAnchor(step.anchor, ls, { threshold: 0.5 }) : null
        const nxt = nextHasText ? findAnchor(nextStep.anchor, ls, { threshold: 0.72 }) : null
        return cur || nxt ? { curInfo: cur, nextInfo: nxt } : null
      })
      : { res: null, lines: [], ms: 0, ok: false }
    const curInfo = (ocr.res && ocr.res.curInfo) || null
    const nextInfo = (ocr.res && ocr.res.nextInfo) || null

    if (nextStep && nextInfo && !curInfo) {
      this.s.stepIndex += 1
      this.s.stepStartedAt = this.clock.now()
      this.s.hintLevel = 1
      this._clearEscalation()
      this.s.anchor = null
      this.log.event('advance', { guideId: this.s.guideId, to: this.s.stepIndex + 1, by: 'click-verify' })
      await this._caption({ mode: 'thinking', title: '看到新界面，正在识别', why: '马上圈出下一步' })
      await this._groundCurrent({ frame, fg, changeAt: this.clock.now(), level: 1, retries: 1, ocrResult: { ok: true, lines: ocr.lines, ms: ocr.ms } })
      this._scheduleEscalation()
    } else if (!nextStep && !curInfo) {
      await this._finish('done', this.s.done || '看起来你已经完成了全部操作')
    } else if (nextStep && nextInfo && curInfo) {
      // Both present: the click probably only toggled something on this page.
      // Re-emphasise the current target instead of advancing blindly.
      if (this.s.anchor) await this._ringShow(this.s.anchor.x, this.s.anchor.y, { emphasis: this.s.hintLevel }, this.s.anchor)
    } else if (cfg.autoAdvance && !curInfo) {
      // Current target vanished but next anchor not found yet: resolve next via fallback.
      if (nextStep) {
        this.s.stepIndex += 1
        this.s.stepStartedAt = this.clock.now()
        this.s.hintLevel = 1
        this._clearEscalation()
        this.s.anchor = null
        this.log.event('advance', { guideId: this.s.guideId, to: this.s.stepIndex + 1, by: 'click-verify-fallback' })
        await this._caption({ mode: 'thinking', title: '看到新界面，正在识别', why: '马上圈出下一步' })
        await this._groundCurrent({ frame, fg, changeAt: this.clock.now(), level: 1, retries: 1, ocrResult: { ok: true, lines: ocr.lines, ms: ocr.ms } })
        this._scheduleEscalation()
      }
    }
  }

  // ---------------------------------------------------------------- controls

  /** A stop click from the caption now needs a second, deliberate confirmation. */
  async _requestCaptionStop(id = 'stop') {
    if (this.s.state !== 'guiding' || this.s.paused) {
      return this.control('stop', { source: 'caption:' + id })
    }
    if (this._stopConfirm) {
      this.log.event('stop-confirmed', { guideId: this.s.guideId })
      return this.control('stop', { source: 'caption:stop-confirmed' })
    }
    this._stopConfirm = true
    this._clearEscalation()
    this.log.event('stop-confirm-shown', { guideId: this.s.guideId, step: this.s.stepIndex + 1 })
    await this._caption({
      mode: 'hint',
      step: this.s.stepIndex + 1,
      total: this.s.steps.length,
      title: '要停止本次引导吗？',
      why: '再点一次「确认停止」结束；点「继续引导」回到刚才的提示',
      keys: [],
      keysLabel: '',
      buttons: [
        { id: 'stay', label: '继续引导', primary: true },
        { id: 'stop', label: '确认停止' },
      ],
    })
    return { ok: true, confirmingStop: true }
  }

  async _cancelStopConfirm() {
    if (!this._stopConfirm || this.s.state !== 'guiding') return { ok: true }
    this._stopConfirm = false
    this.log.event('stop-cancelled', { guideId: this.s.guideId })
    if (this.s.anchor) await this._showStep(this.s.anchor, { level: this.s.hintLevel, keepRing: true })
    else await this._caption(this._captionFor(this._currentStep(), this.s.hintLevel))
    this._scheduleEscalation()
    return { ok: true, confirmingStop: false }
  }

  async control(action, extra = {}) {
    const a = String(action || '').toLowerCase()
    this._stopConfirm = false
    this.log.event('control', { guideId: this.s.guideId, action: a, source: String(extra.source || 'api').slice(0, 60), state: this.s.state })
    if (a === 'stop' || a === 'close') {
      if (this.s.state === 'idle') return { ok: true, state: 'idle' }
      await this._finish('stopped', '引导已停止')
      return { ok: true, state: this.s.state }
    }
    if (a === 'pause') {
      if (this.s.state !== 'guiding' || this.s.paused) return { ok: true, paused: this.s.paused }
      this.s.paused = true
      this.s.pauseReason = extra.reason || 'user'
      this._clearEscalation()
      await this._ringHide()
      const sensitive = this.s.pauseReason === 'sensitive'
      await this._caption({
        mode: 'paused',
        title: sensitive ? '检测到敏感界面，已自动暂停' : '已暂停引导',
        why: sensitive ? '离开这个界面后会自动继续，也可以点「继续」' : `按 ${this._cfg().pauseHotkey} 继续，或点「继续」`,
        buttons: [{ id: 'resume', label: '继续', primary: true }, { id: 'stop', label: '停止' }],
      })
      this.log.event('pause', { reason: this.s.pauseReason })
      return { ok: true, paused: true }
    }
    if (a === 'resume') {
      if (this.s.state !== 'guiding' || !this.s.paused) return { ok: true, paused: false }
      this.s.paused = false
      this.s.pauseReason = ''
      if (this.s.anchor) await this._showStep(this.s.anchor, { level: this.s.hintLevel, keepRing: true })
      else await this._caption(this._captionFor(this._currentStep(), this.s.hintLevel))
      this._scheduleEscalation()
      this.log.event('resume', { guideId: this.s.guideId })
      return { ok: true, paused: false }
    }
    if (this.s.state !== 'guiding') return { ok: false, error: `当前状态为 ${this.s.state}，没有进行中的引导` }

    if (a === 'next') {
      const next = this.s.stepIndex + 1
      if (next >= this.s.steps.length) {
        await this._finish('done', this.s.done || '看起来你已经完成了全部操作')
        return { ok: true, state: this.s.state }
      }
      this.s.stepIndex = next
      this.s.stepStartedAt = this.clock.now()
      this.s.hintLevel = 1
      this._clearEscalation()
      this.s.anchor = null
      if (this._verifyTimer) { clearTimeout(this._verifyTimer); this._verifyTimer = null }
      this.log.event('manual-next', { guideId: this.s.guideId, to: next + 1 })
      await this._caption({ mode: 'thinking', title: '正在定位下一步', why: '马上就好' })
      const frame = await this._call('capture-frame', {}, 12000)
      const fg = await this._foreground()
      this._setFrame(frame)
      await this._groundCurrent({ frame, fg, changeAt: this.clock.now(), level: 1, retries: 1 })
      this._scheduleEscalation()
      return { ok: true, stepIndex: this.s.stepIndex, current: this._currentPublic() }
    }

    if (a === 'retry') {
      this.s.hintLevel = 1
      this._clearEscalation()
      this.s.stepStartedAt = this.clock.now()
      this.log.event('retry', { guideId: this.s.guideId, step: this.s.stepIndex + 1 })
      await this._caption({ mode: 'thinking', title: '正在重新定位', why: '马上就好' })
      const frame = await this._call('capture-frame', {}, 12000)
      const fg = await this._foreground()
      this._setFrame(frame)
      await this._groundCurrent({ frame, fg, changeAt: this.clock.now(), level: 1, retries: 1 })
      this._scheduleEscalation()
      return { ok: true, current: this._currentPublic() }
    }

    return { ok: false, error: `未知操作: ${action}` }
  }

  // ---------------------------------------------------------------- finish

  async _finish(kind, message, { silentRing = false } = {}) {
    const cfg = this._cfg()
    this._clearTimers()
    if (this.s.state === 'idle') return
    const summary = {
      kind,
      message: String(message || '').slice(0, 140),
      steps: this.s.steps.map((p) => p.goal),
      completed: kind === 'done' ? this.s.steps.length : Math.max(0, this.s.stepIndex),
      total: this.s.steps.length,
      wrongClicks: this.s.wrongClicks,
      planMs: Math.round(this.s.planMs),
      durations: this.s.transitions.map((t) => t.totalMs),
    }
    this._stopConfirm = false
    this.s.summary = summary
    this.s.state = 'finished'
    this.s.paused = false
    if (!silentRing) await this._ringHide()
    else await this._ringHide()
    const goals = summary.steps.slice(0, 6).join(' → ')
    await this._caption({
      mode: 'done',
      tone: kind === 'done' ? 'done' : 'plain',
      title: kind === 'done' ? '完成！这一步你已经学会了' : kind === 'stopped' ? '引导已停止' : '本次引导结束',
      why: kind === 'done' ? (this.s.done || message || (goals ? `回顾：${goals}` : '')) : (message || goals || ''),
      buttons: [{ id: 'stop', label: '关闭', primary: true }],
    })
    this.log.event('finish', { guideId: this.s.guideId, kind, completed: summary.completed, total: summary.total })
    if (this._autoHideTimer) clearTimeout(this._autoHideTimer)
    this._autoHideTimer = setTimeout(() => {
      this._caption({ mode: 'hidden' }).catch(() => {})
      if (this.s.state === 'finished') this.s.state = 'idle'
    }, 9000)
    this._autoHideTimer.unref?.()
  }

  async _teardown({ silent = false } = {}) {
    this._clearTimers()
    if (this.s.state === 'idle' && !this.s.steps.length) {
      if (!silent) { await this._ringHide(); await this._caption({ mode: 'hidden' }) }
      return
    }
    await this._ringHide()
    if (silent) await this._caption({ mode: 'hidden' })
    this.s = freshState(0, '', '')
  }

  async dispose() {
    this._clearTimers()
    // A cold helper is not woken just to hide windows that were never shown.
    // Otherwise every plugin cleanup would spawn (and briefly own) a helper.
    if (this.helper && this.helper.alive === false) return
    // Return the work so plugin cleanup can await the final hide before it
    // stops the helper. Firing these calls and immediately stopping the child
    // made every reload log `caption-error: native helper has been stopped`.
    await this._ringHide()
    await this._caption({ mode: 'hidden' })
  }

  // ---------------------------------------------------------------- status

  _currentPublic() {
    const step = this._currentStep()
    if (!step) return null
    return {
      index: this.s.stepIndex + 1,
      total: this.s.steps.length,
      goal: step.goal,
      hint: step.hint,
      why: step.why,
      action: step.action,
      keys: step.keys,
      typeText: step.typeText,
      anchor: this.s.anchor ? { x: this.s.anchor.x, y: this.s.anchor.y, source: this.s.anchor.source, score: this.s.anchor.score, rect: this.s.anchor.rect || null, text: this.s.anchor.text || '' } : null,
      cursorRadius: this.s.anchor ? this._cursorRadius(this.s.anchor) : null,
      hintLevel: this.s.hintLevel,
    }
  }

  status() {
    const lat = this.s.transitions.map((t) => t.totalMs)
    return {
      state: this.s.state,
      guideId: this.s.guideId,
      task: this.s.task,
      app: this.s.app,
      paused: this.s.paused,
      pauseReason: this.s.pauseReason,
      stepIndex: this.s.stepIndex,
      totalSteps: this.s.steps.length,
      hintLevel: this.s.hintLevel,
      current: this._currentPublic(),
      steps: this.s.steps.map((p) => ({ goal: p.goal, hint: p.hint, action: p.action, keys: p.keys })),
      planMs: Math.round(this.s.planMs),
      ocrOk: this.s.ocrOk,
      wrongClicks: this.s.wrongClicks,
      summary: this.s.summary,
      error: this.s.error,
      latency: {
        count: lat.length,
        lastMs: lat.length ? lat[lat.length - 1] : null,
        p50Ms: pct(lat, 50),
        p90Ms: pct(lat, 90),
        transitions: this.s.transitions.slice(-10),
      },
      foreground: this.s.foreground ? { process: this.s.foreground.process, title: this.s.foreground.title } : null,
      config: {
        accent: this._cfg().accent,
        ringRadius: this._cfg().ringRadius,
        pauseHotkey: this._cfg().pauseHotkey,
        autoAdvance: this._cfg().autoAdvance,
        fallbackToVision: this._cfg().fallbackToVision,
      },
    }
  }
}
