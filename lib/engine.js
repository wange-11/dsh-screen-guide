// GuideEngine — the state machine behind guided teaching.
//
// Live decision loop (no upfront step plan):
//   • Every look at a changed screen asks the vision model for ONE next step
//     (or done / blocked), based on the latest screenshot and a short history.
//     There is no known total and no precomputed next-anchor list.
//   • A step is anchored by OCR of its visible label first. When OCR misses we
//     use the decision's tight bbox (0–1000), verify it on a 3× zoom crop, or
//     fall back to a locating call when no box was returned.
//   • After a click on a click-step target, a fresh capture 380 ms later is
//     judged by the model again. Clicks on type/key/scroll/wait/read steps only
//     focus a field and never verify-advance.
//   • While a step is shown, the watch loop polls a cheap 40×24 fingerprint.
//     Hints escalate three levels when the user stalls, a wrong click gets a
//     gentle correction, and the plugin never clicks or types for the user.

import { findAnchor, offsetLines } from './text.js'
import {
  DECISION_SYSTEM, FALLBACK_SYSTEM, buildDecisionPrompt, buildFallbackPrompt,
  buildVisionRefinePrompt, parseJsonLoose, normalizeDecision, normalizeFallback,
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
    thinkMs: 0,
    thinkTotalMs: 0,
    thinkCount: 0,
    installedApps: [],
    locating: false,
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
    this._lastMotionAt = 0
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
    // Any pending motion belonged to the screen before this caption/ring update.
    this._lastMotionAt = 0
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
   * gives hit-testing the real control edges. Return null when the crop does
   * not verify the proposed box; callers must not keep that unverified box.
   */
  async _refineVisionAnchor(step, frame, anchor, level = 1) {
    const jw = Number(frame.jpegWidth) || 0
    const jh = Number(frame.jpegHeight) || 0
    if (!frame.jpeg || !jw || !jh || !frame.width || !frame.height) return null
    const fx = frame.x || 0
    const fy = frame.y || 0
    // Small controls keep the proven 360x240 crop at 3x. Wide targets (an
    // address bar, a toolbar row) need a wider crop to see both edges; use 2x
    // there, and never let the crop grow past a useful share of the preview.
    const rw = anchor.rect ? anchor.rect.w * jw / frame.width : 0
    const rh = anchor.rect ? anchor.rect.h * jh / frame.height : 0
    const cropWidth = Math.min(960, Math.ceil(Math.max(360, rw * 1.2 + 80)))
    const cropHeight = Math.min(600, Math.ceil(Math.max(240, rh * 1.2 + 80)))
    const zoom = Math.max(cropWidth, cropHeight) * 3 > 1600 ? 2 : 3
    const crop = cropAndZoomJpeg(frame.jpeg, {
      frameWidth: frame.width,
      frameHeight: frame.height,
      centerX: anchor.x - fx,
      centerY: anchor.y - fy,
    }, { zoom, cropWidth, cropHeight, quality: 85 })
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
    // Reuse one parsed decision box both as an OCR vote and as the first-pass
    // vision box. A confidently given box is accepted directly; the rest get a
    // zoomed verification below.
    let decisionBox = null
    if (step.anchor && Array.isArray(step.anchor.bbox)) {
      const givenConfidence = Number.isFinite(step.anchor.confidence) ? step.anchor.confidence : 0.8
      const parsedBox = normalizeFallback(
        { found: true, bbox: step.anchor.bbox, confidence: givenConfidence },
        { frameWidth: frame.width, frameHeight: frame.height, offsetX: frame.x || 0, offsetY: frame.y || 0 },
      )
      if (parsedBox.found && parsedBox.rect) decisionBox = parsedBox
    }
    const ocrOpts = decisionBox ? { threshold: 0.6, expectedRect: decisionBox.rect } : { threshold: 0.6 }

    if (ocrResult) {
      lines = ocrResult.lines
      ocrMs = ocrResult.ms || 0
      ocrOk = !!ocrResult.ok
    } else if (step.anchor && step.anchor.text) {
      let m = null
      const o = await this._ocrTwoStage(frame, fg, (ls) => {
        const tm = this.clock.now()
        const hit = findAnchor(step.anchor, ls, ocrOpts)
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
      const m = findAnchor(step.anchor, lines, ocrOpts)
      matchMs = this.clock.now() - tm
      if (m) {
        anchor = { x: m.x, y: m.y, rect: m.rect, score: Math.round(m.score * 100) / 100, text: m.text, source: 'ocr' }
      }
    }

    // A live decision can return its own tight box (0–1000 of this frame).
    // Prefer an OCR match inside that box. A box the model is confident about
    // is used directly to save a whole model round-trip; the rest are verified
    // on a zoomed crop. A missing or unusable refined box is discarded so the
    // full-frame fallback can look again instead of showing a wrong ring.
    if (!anchor && decisionBox) {
      const tb = this.clock.now()
      const candidate = {
        x: decisionBox.x, y: decisionBox.y, rect: decisionBox.rect, score: decisionBox.confidence,
        text: step.anchor.text || '', source: 'vision',
      }
      const confident = Number.isFinite(step.anchor.confidence) && step.anchor.confidence >= 0.85
      this.log.event('vision-anchor', { from: 'decision', x: candidate.x, y: candidate.y, boxed: true, rect: candidate.rect, score: Math.round(candidate.score * 100) / 100 })
      if (confident) {
        anchor = candidate
        source = 'vision'
        this.log.event('vision-anchor-direct', { from: 'decision', x: candidate.x, y: candidate.y, rect: candidate.rect, confidence: step.anchor.confidence })
      } else {
        try {
          const refined = await this._refineVisionAnchor(step, frame, candidate, level)
          if (refined) {
            anchor = refined
            source = 'vision'
            this.log.event('vision-refined', { fromX: candidate.x, fromY: candidate.y, x: refined.x, y: refined.y, rect: refined.rect || null, score: Math.round(refined.score * 100) / 100 })
          } else {
            this.log.event('refine-miss', { from: 'decision', x: candidate.x, y: candidate.y, rect: candidate.rect })
          }
        } catch (err) {
          this.log.event('refine-error', { err: String(err?.message || err).slice(0, 160) })
        }
      }
      visionMs += this.clock.now() - tb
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
      total: 0,
      chip: `第 ${idx} 步`,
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

  // ---------------------------------------------------------------- live thinking

  /**
   * Ask for exactly one next move from the current screenshot. The model sees
   * the short history of what we already suggested, not an assumed total.
   * Returns a normalized decision, or null when the guide changed while waiting.
   */
  async _thinkDecision(reason, { level = 1 } = {}) {
    const cfg = this._cfg()
    const frame = this.s.frame
    if (!frame || !frame.jpeg) throw new Error('没有可用的屏幕画面')
    const guideId = this.s.guideId
    this.s.thinkCount += 1
    const t0 = this.clock.now()
    this.log.event('think-start', { guideId, reason, level, history: this.s.steps.length })
    let res
    try {
      res = await this.llm.ask({
        system: DECISION_SYSTEM,
        prompt: buildDecisionPrompt({
          task: this.s.task,
          app: this.s.app,
          foreground: this.s.foreground,
          installedApps: this.s.installedApps,
          history: this.s.steps,
          reason,
          level,
        }),
        jpegBase64: frame.jpeg,
        maxTokens: 1400,
        temperature: 0.1,
        timeoutMs: cfg.thinkTimeoutMs,
        tag: 'think',
      })
    } catch (err) {
      this.log.event('think-error', { guideId, reason, err: String(err?.message || err).slice(0, 200) })
      throw err
    }
    const ms = this.clock.now() - t0
    this.s.thinkMs = Math.round(ms)
    this.s.thinkTotalMs = Math.round((this.s.thinkTotalMs || 0) + ms)
    if (this.s.guideId !== guideId) return null
    if (this.s.state !== 'guiding' && this.s.state !== 'planning') return null
    if (this.s.paused || this._stopConfirm) return null
    const decision = normalizeDecision(parseJsonLoose(res.text))
    this.log.event('think', {
      guideId, reason, ms: this.s.thinkMs, status: decision.status,
      app: decision.app || '', goal: decision.step ? decision.step.goal : '',
      reasoningChars: res.reasoningChars || 0, finish: res.finish || '',
    })
    if (decision.status === 'invalid') throw new Error(decision.message || '模型没有返回可执行的下一步')
    return decision
  }

  /** Act on a fresh decision: show its one step, or end the guide. */
  async _applyDecision(decision, { reason, frame, fg, changeAt = null, level = 1, replace = false }) {
    if (!decision) return 'stale'
    if (decision.status === 'done') {
      await this._finish(reason === 'start' ? 'empty' : 'done', decision.message || '看起来你已经完成了全部操作', { silentRing: reason === 'start' })
      return 'done'
    }
    if (decision.status === 'blocked') {
      await this._finish('blocked', decision.message || '当前画面暂时无法继续操作', { silentRing: reason === 'start' })
      return 'blocked'
    }
    if (decision.status !== 'step' || !decision.step) throw new Error('模型没有返回可执行的下一步')
    if (decision.app) this.s.app = decision.app
    if (replace && this.s.stepIndex >= 0 && this.s.stepIndex < this.s.steps.length) {
      this.s.steps[this.s.stepIndex] = decision.step
    } else {
      this.s.steps.push(decision.step)
      this.s.stepIndex = this.s.steps.length - 1
    }
    this.s.hintLevel = level
    this.s.stepStartedAt = this.clock.now()
    this.s.anchor = null
    this._clearEscalation()
    await this._groundCurrent({ frame, fg, changeAt, level, retries: 1 })
    this._scheduleEscalation()
    return decision.status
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

      // Immediate feedback before any model call.
      await this._caption({ mode: 'thinking', title: '正在看屏幕，想下一步', why: '先看一眼当前屏幕' })

      const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 15000)
      this._setFrame(frame)
      const fg = await this._foreground()
      let installedApps = []
      try { installedApps = relatedInstalledApps(this.s.task, this.s.app) } catch {}
      this.s.installedApps = installedApps || []

      // One fresh decision for the first move only. There is no step list.
      const changeAt = this.clock.now()
      const decision = await this._thinkDecision('start', { level: 1 })
      if (!decision) return { ok: false, guideId, error: '引导在思考时被停止' }
      if (decision.status === 'step') this.s.state = 'guiding'
      const outcome = await this._applyDecision(decision, { reason: 'start', frame, fg, changeAt, level: 1 })
      if (outcome === 'step') {
        this._startWatch()
        return {
          ok: true,
          guideId,
          app: this.s.app,
          steps: this.s.steps.map((p) => ({ goal: p.goal, hint: p.hint, action: p.action, keys: p.keys })),
          current: this._currentPublic(),
          thinkMs: Math.round(this.s.thinkMs),
          thinkCount: this.s.thinkCount,
          ocr: this.s.ocrOk !== false,
          latency: this.s.transitions.at(-1) || null,
          grounded: !!this.s.anchor,
        }
      }
      return {
        ok: true, guideId, steps: [], message: this.s.summary?.message || decision.message || '',
        state: this.s.state, thinkMs: Math.round(this.s.thinkMs), thinkCount: this.s.thinkCount,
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
  async _groundCurrent(args) {
    const guideId = this.s.guideId
    this.s.locating = true
    try {
      return await this._groundCurrentInner(args)
    } finally {
      if (this.s.guideId === guideId) this.s.locating = false
    }
  }

  async _groundCurrentInner({ frame, fg, changeAt = null, level = 1, retries = 1, ocrResult = null }) {
    const step = this._currentStep()
    if (!step) return null
    const guideId = this.s.guideId
    // The instruction is already decided: show it now, then attach the ring
    // when OCR/vision finishes. The user no longer waits on a blank caption.
    const hintAt = this.clock.now()
    const early = this._captionFor(step, level)
    early.buttons = []
    early.chip = `第 ${this.s.stepIndex + 1} 步 · 找位置中`
    await this._caption(early)
    let curFrame = frame
    let curFg = fg
    let curOcr = ocrResult
    let result = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        await sleep(this._cfg().retrySettleMs)
        try {
          const fresh = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 12000)
          curFrame = fresh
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
      this.s.anchor = result.anchor
      if (this.s.guideId === guideId && this.s.state === 'guiding' && !this.s.paused && !this._stopConfirm) {
        await this._showStep(result.anchor, { level })
      }
    } else if (this.s.guideId === guideId && this.s.state === 'guiding' && !this.s.paused && !this._stopConfirm) {
      this.s.anchor = null
      await this._ringHide()
      await this._caption({
        mode: 'hint',
        step: this.s.stepIndex + 1,
        total: 0,
        chip: `第 ${this.s.stepIndex + 1} 步`,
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

    if (changeAt != null && this.s.guideId === guideId && this.s.state === 'guiding') {
      const rec = {
        step: this.s.stepIndex + 1,
        source: result.source,
        hintMs: Math.max(0, Math.round(hintAt - changeAt)),
        totalMs: Math.round(shownAt - changeAt),
        ocrMs: result.ocrMs,
        matchMs: result.matchMs,
        visionMs: result.visionMs,
        thinkMs: this.s.thinkMs,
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
    this._lastMotionAt = 0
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
          this._lastMotionAt = 0
          await this._call('capture-diff', { reset: true }, 4000).catch(() => {})
          return
        }
        const stableMs = Math.max(0, Number(cfg.changeStableMs) || 0)
        if (stableMs > 0) {
          // A page load, transition or animation can produce many consecutive
          // diffs. Remember only the latest motion and wait for quiet: do not
          // feed every intermediate frame to the vision model (that was the
          // loading loop). A fresh look happens once the screen settles.
          if (!this._lastMotionAt) this.log.event('change-pending', { guideId: this.s.guideId, diff: r.changed })
          this._lastMotionAt = t
          return
        }
        this._lastMotionAt = 0
        this.s.lastChangeAt = t
        await this._handleChange({ changeAt: t, diff: r.changed })
      } else if (this._lastMotionAt) {
        const stableMs = Math.max(0, Number(cfg.changeStableMs) || 0)
        if (stableMs > 0 && t - this._lastMotionAt >= stableMs) {
          const changeAt = this._lastMotionAt
          this._lastMotionAt = 0
          this.s.lastChangeAt = changeAt
          this.log.event('change-stable', { guideId: this.s.guideId, waitedMs: t - changeAt })
          await this._handleChange({ changeAt, diff: 0 })
        }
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
    const guideId = this.s.guideId
    try {
      if (cfg.settleMs > 0) await sleep(cfg.settleMs)
      if (this.s.state !== 'guiding' || this.s.guideId !== guideId || this.s.paused || this._stopConfirm) return
      const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 12000)
      const fg = await this._foreground()
      this._setFrame(frame)
      if (this.s.state !== 'guiding' || this.s.guideId !== guideId || this.s.paused || this._stopConfirm) return
      await this._caption({ mode: 'thinking', title: '看到新界面，正在想下一步', why: '马上就好' })
      // No precomputed next anchor: re-evaluate what to do from this screen.
      const decision = await this._thinkDecision('screen-change', { level: 1 })
      if (!decision) return
      await this._applyDecision(decision, { reason: 'screen-change', frame, fg, changeAt, level: 1 })
    } catch (err) {
      this.log.event('change-error', { err: String(err?.message || err).slice(0, 200) })
      if (this.s.guideId === guideId) await this._thinkFailed(err)
    } finally {
      this._changeBusy = false
      const pending = this._changePending
      this._changePending = null
      if (pending && this.s.state === 'guiding' && !this.s.paused && !this._stopConfirm) {
        this._handleChange(pending).catch(() => {})
      }
    }
  }

  /** Show a recoverable error caption after a decision/locating failure. */
  async _thinkFailed(err) {
    if (this.s.state !== 'guiding') return
    const error = String(err?.message || err).slice(0, 200)
    this.log.event('think-failed', { guideId: this.s.guideId, err: error })
    this._clearEscalation()
    this.s.anchor = null
    await this._ringHide()
    const idx = Math.max(1, this.s.stepIndex + 1)
    await this._caption({
      mode: 'hint', step: idx, total: 0, chip: '第 ' + idx + ' 步',
      title: '刚才没想出来下一步',
      why: '视觉模型暂时没给出可行的一步：' + error.slice(0, 120),
      keysLabel: '', keys: [],
      buttons: [
        { id: 'retry', label: '再想一次', primary: true },
        { id: 'next', label: '下一步' },
        { id: 'stop', label: '停止' },
      ],
    })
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
    if (this.s.state !== 'guiding' || this.s.paused || this._stopConfirm || this._changeBusy) return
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
    const guideId = this.s.guideId
    const step = this._currentStep()
    if (!step || step.action !== 'click') return
    this._changeBusy = true
    try {
      const changeAt = this.clock.now()
      await this._caption({ mode: 'thinking', title: '看到你点了，正在看下一步', why: '马上就好' })
      const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 12000)
      const fg = await this._foreground()
      this._setFrame(frame)
      if (this.s.state !== 'guiding' || this.s.guideId !== guideId || this.s.paused || this._stopConfirm) return
      // Judge the result of the click from the new screenshot, not from a list.
      const decision = await this._thinkDecision('click', { level: 1 })
      if (!decision) return
      await this._applyDecision(decision, { reason: 'click', frame, fg, changeAt, level: 1 })
    } catch (err) {
      this.log.event('verify-error', { err: String(err?.message || err).slice(0, 200) })
      if (this.s.guideId === guideId) await this._thinkFailed(err)
    } finally {
      this._changeBusy = false
      const pending = this._changePending
      this._changePending = null
      if (pending && this.s.state === 'guiding' && !this.s.paused && !this._stopConfirm) {
        this._handleChange(pending).catch(() => {})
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
      total: 0,
      chip: `第 ${this.s.stepIndex + 1} 步`,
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
      if (this._changeBusy) return { ok: false, error: '正在思考下一步，请稍候再试' }
      const guideId = this.s.guideId
      this._clearEscalation()
      if (this._verifyTimer) { clearTimeout(this._verifyTimer); this._verifyTimer = null }
      this.s.hintLevel = 1
      this.log.event('manual-next', { guideId, from: this.s.stepIndex + 1 })
      this._changeBusy = true
      try {
        await this._caption({ mode: 'thinking', title: '好，你在继续，正在看下一步', why: '马上就好' })
        const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 12000)
        const fg = await this._foreground()
        this._setFrame(frame)
        if (this.s.state !== 'guiding' || this.s.guideId !== guideId) return { ok: true, state: this.s.state }
        const changeAt = this.clock.now()
        const decision = await this._thinkDecision('next', { level: 1 })
        if (!decision) return { ok: true, state: this.s.state }
        await this._applyDecision(decision, { reason: 'next', frame, fg, changeAt, level: 1 })
        return { ok: true, state: this.s.state, stepIndex: this.s.stepIndex, current: this._currentPublic() }
      } catch (err) {
        const error = String(err?.message || err).slice(0, 200)
        this.log.event('control-next-error', { err: error })
        await this._thinkFailed(err)
        return { ok: false, error }
      } finally {
        this._changeBusy = false
      }
    }

    if (a === 'retry') {
      if (this._changeBusy) return { ok: false, error: '正在思考下一步，请稍候再试' }
      const guideId = this.s.guideId
      this._clearEscalation()
      if (this._verifyTimer) { clearTimeout(this._verifyTimer); this._verifyTimer = null }
      this.s.hintLevel = 1
      this.s.stepStartedAt = this.clock.now()
      this.log.event('retry', { guideId, step: this.s.stepIndex + 1 })
      this._changeBusy = true
      try {
        await this._caption({ mode: 'thinking', title: '再看一眼，重新想一次', why: '马上就好' })
        const frame = await this._call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 12000)
        const fg = await this._foreground()
        this._setFrame(frame)
        if (this.s.state !== 'guiding' || this.s.guideId !== guideId) return { ok: true, state: this.s.state }
        const changeAt = this.clock.now()
        const decision = await this._thinkDecision('retry', { level: 1 })
        if (!decision) return { ok: true, state: this.s.state }
        await this._applyDecision(decision, { reason: 'retry', frame, fg, changeAt, level: 1, replace: true })
        return { ok: true, state: this.s.state, current: this._currentPublic() }
      } catch (err) {
        const error = String(err?.message || err).slice(0, 200)
        this.log.event('control-retry-error', { err: error })
        await this._thinkFailed(err)
        return { ok: false, error }
      } finally {
        this._changeBusy = false
      }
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
      stepsOffered: this.s.steps.length,
      wrongClicks: this.s.wrongClicks,
      thinkCount: this.s.thinkCount,
      thinkMs: Math.round(this.s.thinkMs),
      thinkTotalMs: Math.round(this.s.thinkTotalMs || 0),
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
    this.log.event('finish', { guideId: this.s.guideId, kind, completed: summary.completed, stepsOffered: summary.stepsOffered, thinkCount: summary.thinkCount })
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
      total: null,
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
      totalSteps: null,
      stepsOffered: this.s.steps.length,
      hintLevel: this.s.hintLevel,
      locating: this.s.locating,
      current: this._currentPublic(),
      steps: this.s.steps.map((p) => ({ goal: p.goal, hint: p.hint, action: p.action, keys: p.keys })),
      thinkMs: Math.round(this.s.thinkMs),
      thinkTotalMs: Math.round(this.s.thinkTotalMs),
      thinkCount: this.s.thinkCount,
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
        fallbackToVision: this._cfg().fallbackToVision,
      },
    }
  }
}
