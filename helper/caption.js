// Key-hint caption: a mini floating window docked at the bottom of the work
// area. Shows the step progress, a one-line hint, an optional "why" line,
// keycap-style key hints and clickable buttons (下一步 / 重来 / 停止).
//
// The window is rebuilt when its size changes; hover only recomposes pixels.
// Clicking a button never activates the window (WS_EX_NOACTIVATE), so keyboard
// focus stays in whatever app the user is learning.

import { LayeredWindow, mouseXY, WM } from './windows.js'
import { Canvas, TextRasterizer, roundRectSdf } from './render.js'
import { SystemParametersInfoW, SPI_GETWORKAREA, uiScale } from './win32.js'

const MAX_W_LOGICAL = 820
const PAD_LOGICAL = 20
const BTN_H_LOGICAL = 38
const BTN_GAP_LOGICAL = 8
const BTN_RADIUS_LOGICAL = 12
const BAR_RADIUS_LOGICAL = 22
const KEY_H_LOGICAL = 32
const CHIP_H_LOGICAL = 24
// Transparent margin around the card so a soft drop shadow can fade out
// completely before the window edge.
const SHADOW_LOGICAL = 20
const SHADOW_DROP_LOGICAL = 4

const BG = [24, 26, 31]
const WHITE = [255, 255, 255]
const KEY_BG = [244, 245, 247]
const KEY_TEXT = [17, 19, 23]

const TITLE_FONT = { size: 17, weight: 600 }
const WHY_FONT = { size: 13.5, weight: 400 }
const BTN_FONT = { size: 14, weight: 500 }
const KEY_FONT = { size: 14, weight: 600 }
const CHIP_FONT = { size: 12, weight: 600 }

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
  if (!m) return [255, 90, 31]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export class CaptionWindow {
  constructor({ onButton = () => {} } = {}) {
    this.raster = new TextRasterizer()
    this.onButton = onButton
    this.scale = uiScale()
    this.state = null
    this.hover = null
    this.pressed = null
    this.hitRects = []
    this.frames = new Map()
    this.shadows = new Map()
    this.win = null
    this.winW = 0
    this.winH = 0
    this.winX = 0
    this.winY = 0
    this.visible = false
    this.dotTimer = null
    this.dotPhase = 0
  }

  _workArea() {
    const rect = { left: 0, top: 0, right: 0, bottom: 0 }
    SystemParametersInfoW(SPI_GETWORKAREA, 0, rect, 0)
    return rect
  }

  _ensureWindow(w, h) {
    if (this.win && this.winW === w && this.winH === h) return
    if (this.win) {
      try { this.win.destroy() } catch {}
      this.win = null
    }
    this.winW = w
    this.winH = h
    this.win = new LayeredWindow({
      width: w,
      height: h,
      clickThrough: false,
      onMessage: (msg, wParam, lParam) => this._onMessage(msg, wParam, lParam),
    })
    this.visible = false
  }

  _onMessage(msg, wParam, lParam) {
    if (msg === WM.MOUSEMOVE) {
      const { x, y } = mouseXY(lParam)
      const id = this._hit(x, y)
      if (id !== this.hover) {
        this.hover = id
        this._present()
      }
      return 0
    }
    if (msg === WM.LBUTTONDOWN) {
      const { x, y } = mouseXY(lParam)
      this.pressed = this._hit(x, y)
      return 0
    }
    if (msg === WM.LBUTTONUP) {
      const { x, y } = mouseXY(lParam)
      const id = this._hit(x, y)
      const pressed = this.pressed
      this.pressed = null
      if (id && id === pressed) {
        try { this.onButton(id) } catch { /* host handles */ }
      }
      return 0
    }
    return undefined
  }

  _hit(x, y) {
    for (const r of this.hitRects) {
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return r.id
    }
    return null
  }

  /** Whether a screen-space point is currently over one of our caption buttons. */
  screenPointHit(sx, sy) {
    if (!this.visible) return false
    return this._hit(sx - this.winX, sy - this.winY) !== null
  }

  /** Replace the caption content. `state.mode === 'hidden'` hides the window. */
  set(state) {
    if (!state || state.mode === 'hidden') {
      this.hide()
      return
    }
    this.state = { accent: '#ff5a1f', buttons: [], ...state }
    this.pressed = null
    if (this.hover && !this.state.buttons.some((b) => b.id === this.hover)) this.hover = null
    this.dotPhase = 0
    if (this.state.mode === 'thinking') {
      if (!this.dotTimer) this.dotTimer = setInterval(() => {
        this.dotPhase = (this.dotPhase + 1) % 4
        this._present()
      }, 320)
    } else if (this.dotTimer) {
      clearInterval(this.dotTimer)
      this.dotTimer = null
    }
    this._present()
  }

  hide() {
    if (this.dotTimer) {
      clearInterval(this.dotTimer)
      this.dotTimer = null
    }
    if (this.win) this.win.hide()
    this.visible = false
    this.hover = null
    this.pressed = null
  }

  destroy() {
    this.hide()
    if (this.win) { try { this.win.destroy() } catch {} }
    this.win = null
    try { this.raster.dispose() } catch {}
  }

  _present() {
    if (!this.state) return
    const frame = this._compose(this.state, this.hover)
    this._ensureWindow(frame.w, frame.h)
    this.hitRects = frame.hits
    const work = this._workArea()
    const x = Math.round(work.left + (work.right - work.left - frame.w) / 2)
    const y = Math.round(work.bottom - 44 * this.scale - frame.h + (frame.pad || 0))
    this.win.present(x, y, frame.canvas)
    this.winX = x
    this.winY = y
    this.visible = true
  }

  _compose(state, hover) {
    const dotKey = state.mode === 'thinking' ? this.dotPhase : 0
    const key = JSON.stringify([state, hover, dotKey])
    const cached = this.frames.get(key)
    if (cached) return cached

    const S = this.scale
    const R = this.raster
    const px = (v) => Math.max(1, Math.round(v * S))
    const font = (f) => ({ size: f.size * S, weight: f.weight })
    const accent = hexToRgb(state.accent)
    const buttons = Array.isArray(state.buttons) ? state.buttons : []

    const PAD = px(PAD_LOGICAL)
    const BTN_H = px(BTN_H_LOGICAL)
    const BTN_GAP = px(BTN_GAP_LOGICAL)
    const BTN_RADIUS = px(BTN_RADIUS_LOGICAL)
    const BAR_RADIUS = px(BAR_RADIUS_LOGICAL)
    const KEY_H = px(KEY_H_LOGICAL)
    const CHIP_H = px(CHIP_H_LOGICAL)
    const MAX_W = px(MAX_W_LOGICAL)

    const btnMetrics = buttons.map((b) => {
      const m = R.measure(b.label, { ...font(BTN_FONT), singleLine: true })
      return { ...b, w: Math.max(px(64), m.width + px(30)) }
    })
    const buttonsW = btnMetrics.reduce((s, b) => s + b.w, 0) + Math.max(0, btnMetrics.length - 1) * BTN_GAP

    // Step indicator: a row of progress dots + "2/5". Falls back to `state.chip` text.
    const stepTotal = Number(state.total) || 0
    const stepNow = Number(state.step) || 0
    const showDots = state.mode === 'hint' && stepTotal > 0 && stepNow > 0 && !state.chip
    const dotR = px(4.2)
    const dotGap = px(6)
    const dotW = px(18)
    const dots = showDots ? Math.min(stepTotal, 9) : 0
    let chipText = state.chip || ''
    let chipM = null
    let chipW = 0
    if (showDots) {
      chipM = R.rasterize(`${stepNow}/${stepTotal}`, { ...font(CHIP_FONT), singleLine: true })
      let dw = 0
      for (let i = 0; i < dots; i++) dw += i + 1 === stepNow ? dotW : dotR * 2
      chipW = dw + Math.max(0, dots - 1) * dotGap + px(8) + chipM.width
    } else if (chipText) {
      chipM = R.rasterize(chipText, { ...font(CHIP_FONT), singleLine: true })
      chipW = chipM.width + px(20)
    }

    const innerMax = MAX_W - PAD * 2
    const doneBadgeBlock = state.tone === 'done' ? px(32) : 0
    const chipBlock = chipW ? chipW + px(10) : doneBadgeBlock
    const dotsTail = state.mode === 'thinking' ? px(36) : 0
    const titleLeft = PAD + chipBlock
    const titleMax = Math.max(px(160), innerMax - chipBlock - dotsTail - (buttonsW ? buttonsW + px(18) : 0))
    const titleText = state.title || ''
    const titleM = titleText ? R.rasterize(titleText, { ...font(TITLE_FONT), maxWidth: titleMax }) : null
    const rowH = Math.max(titleM ? titleM.height : 0, BTN_H, CHIP_H)

    const whyText = state.why || ''
    const whyM = whyText ? R.rasterize(whyText, { ...font(WHY_FONT), maxWidth: innerMax }) : null

    // Keys row: [label] [keycap] + [keycap] ...
    const keyItems = []
    let keysW = 0
    if (Array.isArray(state.keys) && state.keys.length) {
      let x = 0
      if (state.keysLabel) {
        const lm = R.rasterize(state.keysLabel, { ...font(WHY_FONT), singleLine: true })
        keyItems.push({ type: 'label', m: lm, x })
        x += lm.width + px(8)
      }
      state.keys.forEach((k, i) => {
        if (i > 0) {
          const pm = R.rasterize('+', { ...font(WHY_FONT), singleLine: true })
          keyItems.push({ type: 'plus', m: pm, x })
          x += px(18)
        }
        const km = R.measure(String(k), { ...font(KEY_FONT), singleLine: true })
        const kw = Math.max(px(32), km.width + px(20))
        keyItems.push({ type: 'key', text: String(k), x, w: kw })
        x += kw
      })
      keysW = x
    }

    const titleBlock = chipBlock + (titleM ? titleM.width + dotsTail : 0)
    const contentW = Math.max(titleBlock + (buttonsW ? buttonsW + px(18) : 0), whyM ? whyM.width : 0, keysW, buttonsW)
    const w = Math.min(MAX_W, PAD * 2 + contentW)
    const h = PAD * 2 + rowH + (whyM ? px(6) + whyM.height : 0) + (keysW ? px(10) + KEY_H : 0)

    const canvas = new Canvas(w, h)
    canvas.fillRoundRect(0.5, 0.5, w - 1, h - 1, BAR_RADIUS, BG, 0.94)
    canvas.strokeRoundRect(0.5, 0.5, w - 1, h - 1, BAR_RADIUS, WHITE, 0.14, 1)

    const rowY = PAD
    const rowMid = rowY + rowH / 2
    if (showDots && chipM) {
      let dx = PAD
      for (let i = 0; i < dots; i++) {
        if (i + 1 === stepNow) {
          // the current step is a small accent pill, the rest stay quiet dots
          canvas.fillRoundRect(dx, rowMid - dotR, dotW, dotR * 2, dotR, accent, 1)
          canvas.fillCircle(dx + dotW / 2, rowMid, dotR * 0.52, WHITE, 0.95)
          dx += dotW + dotGap
        } else {
          const cx = dx + dotR
          if (i + 1 < stepNow) canvas.fillCircle(cx, rowMid, dotR, accent, 0.9)
          else canvas.fillCircle(cx, rowMid, dotR, WHITE, 0.18)
          dx += dotR * 2 + dotGap
        }
      }
      dx += px(8) - dotGap
      canvas.drawMask(chipM.mask, chipM.w, chipM.h, dx, Math.round(rowMid - chipM.height / 2), WHITE, 0.62)
    } else if (chipM) {
      const cy = rowY + Math.round((Math.min(rowH, px(26)) - CHIP_H) / 2)
      canvas.fillRoundRect(PAD, cy, chipW, CHIP_H, CHIP_H / 2, accent, 0.96)
      canvas.drawMask(chipM.mask, chipM.w, chipM.h, PAD + Math.round((chipW - chipM.width) / 2), cy + Math.round((CHIP_H - chipM.height) / 2), WHITE, 0.98)
    }
    if (titleM) {
      const tx = titleLeft
      if (state.tone === 'done') {
        // green check badge before the title
        const badgeR = px(11)
        const bx = PAD + badgeR
        const by = rowMid
        canvas.fillCircle(bx, by, badgeR * 1.45, [34, 197, 94], 0.16)
        canvas.fillCircle(bx, by, badgeR, [34, 197, 94], 1)
        // crisp round-capped check mark (smooth, no dot chain)
        const pts = [[-0.42, 0.02], [-0.12, 0.32], [0.44, -0.3]]
        const cw = Math.max(2, px(2.6))
        for (let i = 0; i < 2; i++) {
          const p0 = pts[i], p1 = pts[i + 1]
          canvas.strokeLine(bx + p0[0] * badgeR, by + p0[1] * badgeR, bx + p1[0] * badgeR, by + p1[1] * badgeR, cw, WHITE, 1)
        }
      }
      canvas.drawMask(titleM.mask, titleM.w, titleM.h, tx, rowY, WHITE, 0.97)
      if (state.mode === 'thinking') {
        // three animated dots trailing the title
        const ph = dotKey / 4
        const baseX = tx + titleM.width + px(8)
        const cyD = rowY + Math.min(titleM.height, px(22)) / 2 + px(1)
        for (let i = 0; i < 3; i++) {
          const a = 0.25 + 0.75 * Math.max(0, Math.sin(Math.PI * 2 * (ph + i * 0.18)))
          canvas.fillCircle(baseX + i * px(9), cyD, px(2.6), WHITE, a)
        }
      }
    }

    const hits = []
    let bx = w - PAD - buttonsW
    for (const b of btnMetrics) {
      const by = rowY + Math.round((rowH - BTN_H) / 2)
      const isHover = hover === b.id
      if (b.primary) {
        canvas.fillRoundRect(bx, by, b.w, BTN_H, BTN_RADIUS, accent, 1)
        // soft top-light + rim make the accent button feel raised
        canvas.fillRoundRect(bx + 1, by + 1, b.w - 2, Math.round(BTN_H * 0.46), BTN_RADIUS, WHITE, 0.10)
        canvas.strokeRoundRect(bx + 0.5, by + 0.5, b.w - 1, BTN_H - 1, BTN_RADIUS, WHITE, 0.22, 1)
        if (isHover) canvas.fillRoundRect(bx, by, b.w, BTN_H, BTN_RADIUS, WHITE, 0.16)
      } else {
        canvas.fillRoundRect(bx, by, b.w, BTN_H, BTN_RADIUS, WHITE, isHover ? 0.2 : 0.08)
        canvas.strokeRoundRect(bx + 0.5, by + 0.5, b.w - 1, BTN_H - 1, BTN_RADIUS, WHITE, isHover ? 0.34 : 0.18, 1)
      }
      const m = R.rasterize(b.label, { ...font(BTN_FONT), singleLine: true })
      canvas.drawMask(m.mask, m.w, m.h, bx + Math.round((b.w - m.width) / 2), by + Math.round((BTN_H - m.height) / 2), WHITE, b.primary ? 0.98 : 0.9)
      hits.push({ id: b.id, x: bx, y: by, w: b.w, h: BTN_H })
      bx += b.w + BTN_GAP
    }

    let y = rowY + rowH
    if (whyM) {
      y += px(6)
      canvas.drawMask(whyM.mask, whyM.w, whyM.h, PAD, y, WHITE, 0.68)
      y += whyM.height
    }
    if (keysW) {
      y += px(10)
      for (const it of keyItems) {
        if (it.type === 'label') {
          canvas.drawMask(it.m.mask, it.m.w, it.m.h, PAD + it.x, y + Math.round((KEY_H - it.m.height) / 2), WHITE, 0.62)
        } else if (it.type === 'plus') {
          canvas.drawMask(it.m.mask, it.m.w, it.m.h, PAD + it.x + Math.round((px(18) - it.m.width) / 2), y + Math.round((KEY_H - it.m.height) / 2), WHITE, 0.5)
        } else {
          const kx = PAD + it.x
          canvas.fillRoundRect(kx, y, it.w, KEY_H, px(8), KEY_BG, 0.97)
          // a darker bottom lip gives the keycap a subtle raised edge
          canvas.fillRoundRect(kx + px(1), y + KEY_H - px(5), it.w - px(2), px(4), px(2), [15, 23, 42], 0.14)
          canvas.strokeRoundRect(kx + 0.5, y + 0.5, it.w - 1, KEY_H - 1, px(8), [15, 23, 42], 0.26, 1)
          const km = R.rasterize(it.text, { ...font(KEY_FONT), singleLine: true })
          canvas.drawMask(km.mask, km.w, km.h, kx + Math.round((it.w - km.width) / 2), y + Math.round((KEY_H - km.height) / 2), KEY_TEXT, 0.96)
        }
      }
    }

    // Float the card on a soft drop shadow. The window is larger than the card
    // by `sp` on every side so the shadow can fade to zero before the edge.
    const sp = px(SHADOW_LOGICAL)
    const outW = w + sp * 2
    const outH = h + sp * 2
    const drop = px(SHADOW_DROP_LOGICAL)
    const shadow = this._shadow(outW, outH, w, h, sp, drop, BAR_RADIUS)
    const out = new Canvas(outW, outH)
    out.data.set(shadow.data)
    out.blit(canvas, sp, sp)
    for (const hit of hits) { hit.x += sp; hit.y += sp }

    const frame = { canvas: out, w: outW, h: outH, pad: sp, hits }
    if (this.frames.size >= 24) this.frames.delete(this.frames.keys().next().value)
    this.frames.set(key, frame)
    return frame
  }

  /**
   * Soft drop shadow for a card of the given size. The shadow is cached by
   * geometry because hover and caption text changes reuse the same card size.
   * Only the band outside the card is sampled: the card covers the rest.
   */
  _shadow(outW, outH, w, h, sp, drop, radius) {
    const key = `${outW}x${outH}:${sp}:${drop}:${radius}`
    const hit = this.shadows.get(key)
    if (hit) return hit
    const c = new Canvas(outW, outH)
    const data = c.data
    const band = (x0, x1, y0, y1) => {
      if (x1 <= x0 || y1 <= y0) return
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const sd = roundRectSdf(xx + 0.5 - sp, yy + 0.5 - sp - drop, 0.5, 0.5, w - 1, h - 1, radius)
          if (sd >= sp) continue
          const t = sd <= 0 ? 1 : 1 - sd / sp
          const a = 0.5 * Math.pow(t, 1.6)
          if (a < 0.002) continue
          data[(yy * outW + xx) * 4 + 3] = Math.round(a * 255)
        }
      }
    }
    const cx0 = sp + radius
    const cx1 = sp + w - radius
    for (let yy = drop; yy < outH; yy++) {
      if (yy >= sp && yy < sp + h) {
        if (yy >= sp + radius && yy < sp + h - radius) {
          // straight side rows: only the two bands beside the opaque card
          band(0, sp, yy, yy + 1)
          band(sp + w, outW, yy, yy + 1)
        } else {
          // corner band: the top/bottom edge needs a full scan
          band(0, cx0, yy, yy + 1)
          band(cx1, outW, yy, yy + 1)
        }
      } else {
        band(0, outW, yy, yy + 1)
      }
    }
    this.shadows.set(key, c)
    if (this.shadows.size > 4) this.shadows.delete(this.shadows.keys().next().value)
    return c
  }
}
