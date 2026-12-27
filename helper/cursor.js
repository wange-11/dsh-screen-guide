// GuideCursor — the animated, color-cycling pointer that shows the user where
// to click. Replaces the plain ring with a small "magic pointer":
//
//   • a crisp arrow cursor whose tip sits exactly on the target,
//   • a breathing "aurora" ring: a conic hue band (hue travels around the
//     circle) with white keylines, a rotating white glint and a soft halo,
//   • expanding ripple waves,
//   • orbiting sparkles,
//   • a continuous hue cycle (warm orange → pink → violet → blue → teal → back)
//     so the pointer stays eye-catching without being harsh,
//   • a gentle "tap" bob along the arrow axis, faster at higher emphasis.
//
// Performance: the window is ~300×300 px; per-pixel distances and the arrow's
// fill/outline/shadow masks are computed once at setup, so each animation frame
// is a handful of table lookups + a few multiply-adds (~2–4 ms).

import { LayeredWindow } from './windows.js'
import { Canvas } from './render.js'
import { uiScale } from './win32.js'

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** HSL (h in degrees, s/l in 0..1) → [r, g, b] in 0..255. */
export function hslToRgb(h, s, l) {
  const hh = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0, g = 0, b = 0
  if (hh < 60) { r = c; g = x }
  else if (hh < 120) { r = x; g = c }
  else if (hh < 180) { g = c; b = x }
  else if (hh < 240) { g = x; b = c }
  else if (hh < 300) { r = x; b = c }
  else { r = c; b = x }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

// A static half-degree HSL palette. The aurora ring just indexes into it, so
// adding an angle-dependent hue gradient costs one table lookup per pixel.
const HUE_LUT = (() => {
  const lut = new Uint8Array(720 * 3)
  for (let i = 0; i < 720; i++) {
    const [r, g, b] = hslToRgb(i / 2, 0.88, 0.58)
    lut[i * 3] = r
    lut[i * 3 + 1] = g
    lut[i * 3 + 2] = b
  }
  return lut
})()

// Classic arrow silhouette, tip at (0,0), pointing down-right, unit = 1 px at scale 1.
const ARROW = [
  [0, 0], [0, 16.5], [4.0, 12.9], [6.9, 19.6], [9.9, 18.3], [7.0, 11.8], [11.6, 11.3],
]

function pointInPolygon(px, py, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1]
    const xj = poly[j][0], yj = poly[j][1]
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay
  const wx = px - ax, wy = py - ay
  const len2 = vx * vx + vy * vy
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = px - (ax + t * vx), dy = py - (ay + t * vy)
  return Math.sqrt(dx * dx + dy * dy)
}

function polygonSdf(px, py, poly) {
  let d = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    const dd = distToSegment(px, py, a[0], a[1], b[0], b[1])
    if (dd < d) d = dd
  }
  return pointInPolygon(px, py, poly) ? -d : d
}

export class GuideCursor {
  constructor({ radius = 44, color = [255, 90, 31] } = {}) {
    this.scale = uiScale()
    this.baseHue = this._hueFromRgb(color)
    this.emphasis = 1
    this._init(Math.round(radius * this.scale))
  }

  _hueFromRgb(rgb) {
    const [r, g, b] = (Array.isArray(rgb) && rgb.length === 3 ? rgb : [255, 90, 31]).map((v) => v / 255)
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    if (max === min) return 20
    const d = max - min
    let h
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
    else if (max === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
    return Math.round(h)
  }

  _init(R) {
    // A new target size replaces the window and canvas. Stop the old animation
    // interval first so it cannot keep ticking alongside the new one.
    if (this.timer) clearInterval(this.timer)
    if (this.win) { try { this.win.destroy() } catch { /* ignore */ } }
    const S = this.scale
    this.R = R
    this.half = Math.ceil(R * 1.62 + 30 * S)
    this.size = this.half * 2
    this.win = new LayeredWindow({ width: this.size, height: this.size, clickThrough: true })
    this.canvas = new Canvas(this.size, this.size)
    const size = this.size
    const half = this.half

    // Precompute distance from centre for every pixel, plus the active annulus
    // list (pixels that can ever be touched by halo / ring / ripples / sparkles).
    this.dist = new Float32Array(size * size)
    const outer = R * 1.62 + 16 * S
    this.ringIdx = []
    for (let y = 0; y < size; y++) {
      const dy = y + 0.5 - half
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - half
        const d = Math.sqrt(dx * dx + dy * dy)
        const i = y * size + x
        this.dist[i] = d
        if (d <= outer) this.ringIdx.push(i)
      }
    }

    // Polar angle of every ring pixel: powers the conic (aurora) hue band and
    // the rotating glint. Precomputed once; per-frame work is a lookup only.
    this.ringAngle = new Float32Array(this.ringIdx.length)
    for (let n = 0; n < this.ringIdx.length; n++) {
      const i = this.ringIdx[n]
      this.ringAngle[n] = Math.atan2(Math.floor(i / size) + 0.5 - half, (i % size) + 0.5 - half)
    }

    // Arrow masks (fill / outline / shadow) over the arrow's bounding box.
    const A = 1.92 * S
    const pad = Math.ceil(4 * S)
    const ax0 = half - pad
    const ay0 = half - pad
    const ax1 = Math.min(size - 1, Math.ceil(half + 14 * A + 4 * S))
    const ay1 = Math.min(size - 1, Math.ceil(half + 21 * A + 4 * S))
    const bw = ax1 - ax0 + 1
    const bh = ay1 - ay0 + 1
    this.arrow = { ax0, ay0, bw, bh, fill: new Float32Array(bw * bh), outline: new Float32Array(bw * bh), shadow: new Float32Array(bw * bh) }
    const poly = ARROW.map(([x, y]) => [x * A, y * A])
    const ow = 2.3 * S
    const shx = 1.5 * S
    const shy = 2.4 * S
    const soft = 3.0 * S
    const sdfCache = new Float32Array(bw * bh)
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const lx = x + ax0 - half
        const ly = y + ay0 - half
        const sd = polygonSdf(lx, ly, poly)
        sdfCache[y * bw + x] = sd
      }
    }
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const i = y * bw + x
        const sd = sdfCache[i]
        // fill: 2×2 supersample for smooth edges
        const lx = x + ax0 - half
        const ly = y + ay0 - half
        let cov = 0
        for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
          if (pointInPolygon(lx + (sx ? 0.25 : -0.25), ly + (sy ? 0.25 : -0.25), poly)) cov += 0.25
        }
        this.arrow.fill[i] = cov
        this.arrow.outline[i] = clamp01(0.5 + (ow - sd) / 1.0)
        // shadow sampled from the sdf shifted by (shx, shy)
        const sxq = x - shx, syq = y - shy
        let sd2
        const ix = Math.round(sxq), iy = Math.round(syq)
        if (ix >= 0 && iy >= 0 && ix < bw && iy < bh) sd2 = sdfCache[iy * bw + ix]
        else sd2 = polygonSdf(lx - shx, ly - shy, poly)
        const t = clamp01((soft - sd2) / soft)
        this.arrow.shadow[i] = 0.40 * t * t
      }
    }

    this.timer = null
    this.t0 = 0
    this.cx = 0
    this.cy = 0
  }

  get visible() {
    return this.win.visible
  }

  /** Show the pointer with its tip at (cx, cy) in virtual-screen pixels. */
  show(cx, cy, { radius, color, emphasis } = {}) {
    if (Array.isArray(color) && color.length === 3) this.baseHue = this._hueFromRgb(color)
    if (Number.isFinite(emphasis) && emphasis >= 1) this.emphasis = Math.min(3, Math.round(emphasis))
    if (Number.isFinite(radius) && radius > 8) {
      const R = Math.round(radius * this.scale)
      if (R !== this.R) this._init(R)
    }
    this.cx = cx
    this.cy = cy
    this.t0 = performance.now()
    this._render(0)
    this._present()
    if (!this.timer) this.timer = setInterval(() => this._tick(), 33)
  }

  _tick() {
    if (!this.win.visible) return
    this._render(performance.now() - this.t0)
    this._present()
  }

  _present() {
    this.win.present(Math.round(this.cx - this.half), Math.round(this.cy - this.half), this.canvas)
  }

  hide() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.win.hide()
  }

  destroy() {
    this.hide()
    try { this.win.destroy() } catch { /* ignore */ }
  }

  _render(elapsed) {
    const S = this.scale
    const R = this.R
    const size = this.size
    const half = this.half
    const data = this.canvas.data
    data.fill(0)

    const speed = 1 + 0.45 * (this.emphasis - 1)
    const t = elapsed * speed
    const hue = this.baseHue + (t / 5600) * 360
    const [cr, cg, cb] = hslToRgb(hue, 0.88, 0.58)
    const cr1 = cr / 255, cg1 = cg / 255, cb1 = cb / 255

    const phase = (t / 1300) % 1
    const pulse = 1 + 0.05 * Math.sin(phase * Math.PI * 2)
    const r = R * pulse
    const thick = Math.max(4, R * 0.125)
    const ringOuter = r + thick / 2 + 2.2 * S
    const ringInner = r - thick / 2 - 2.2 * S
    const inv2s2 = 1 / (2 * (R * 0.24) * (R * 0.24))
    const waveSpan = R * 0.64
    const waveBand = 1.9 * S
    const waveAmp = 0.5 * (this.emphasis >= 2 ? 1.15 : 1)
    const haloAmp = 0.32 * (this.emphasis >= 3 ? 1.25 : 1)
    const glowR = R * 0.5
    const invGlow = 1 / (glowR * glowR)

    // Ripple colours: hue drifts as each wave expands.
    const waveCols = []
    for (let k = 0; k < 2; k++) {
      const wp = (t / 1150 + k * 0.5) % 1
      waveCols.push({ wp, rgb: hslToRgb(hue + 40 + wp * 70, 0.9, 0.62) })
    }

    const idx = this.ringIdx
    const dist = this.dist
    const angle = this.ringAngle
    const sweep = (t / 2400) * Math.PI * 2
    const hueSpread = 95
    for (let n = 0; n < idx.length; n++) {
      const i = idx[n]
      const d = dist[i]
      const ang = angle[n]
      const p = i * 4
      let A = 0, B = 0, G = 0, Rr = 0

      // halo
      const hd = d - r
      let a = haloAmp * Math.exp(-(hd * hd) * inv2s2)
      if (a > 0.002) { Rr = cr1 * a; G = cg1 * a; B = cb1 * a; A = a }

      // ripples
      for (let k = 0; k < 2; k++) {
        const w = waveCols[k]
        const rw = r + 4 * S + w.wp * waveSpan
        a = clamp01(0.5 + waveBand - Math.abs(d - rw)) * (1 - w.wp) * (1 - w.wp) * waveAmp
        if (a > 0.002) {
          const wr = w.rgb[0] / 255, wg = w.rgb[1] / 255, wb = w.rgb[2] / 255
          Rr = wr * a + Rr * (1 - a); G = wg * a + G * (1 - a); B = wb * a + B * (1 - a); A = a + A * (1 - a)
        }
      }

      // inner tint (same aurora colours as the ring) + soft centre glow
      if (d < r) {
        const f = 1 - d / r
        const hi = ((Math.floor((hue + ((ang + Math.PI) / (Math.PI * 2)) * hueSpread) * 2) % 720) + 720) % 720 * 3
        a = 0.16 * f * f
        Rr = HUE_LUT[hi] / 255 * a + Rr * (1 - a); G = HUE_LUT[hi + 1] / 255 * a + G * (1 - a); B = HUE_LUT[hi + 2] / 255 * a + B * (1 - a); A = a + A * (1 - a)
        a = 0.26 * Math.exp(-d * d * invGlow)
        if (a > 0.002) { Rr = cr1 * a + Rr * (1 - a); G = cg1 * a + G * (1 - a); B = cb1 * a + B * (1 - a); A = a + A * (1 - a) }
      }

      // main ring — an aurora band whose hue travels around the circle
      const ringD = clamp01(0.5 + thick / 2 - Math.abs(d - r))
      if (ringD > 0.002) {
        const hi = ((Math.floor((hue + ((ang + Math.PI) / (Math.PI * 2)) * hueSpread) * 2) % 720) + 720) % 720 * 3
        Rr = HUE_LUT[hi] / 255 * ringD + Rr * (1 - ringD); G = HUE_LUT[hi + 1] / 255 * ringD + G * (1 - ringD); B = HUE_LUT[hi + 2] / 255 * ringD + B * (1 - ringD); A = ringD + A * (1 - ringD)
        // one soft white glint circles the rim like light on a glass ring
        let da = ang - sweep
        da -= Math.round(da / (Math.PI * 2)) * Math.PI * 2
        const gl = Math.exp(-(da * da) / (2 * 0.42 * 0.42)) * 0.62 * ringD
        if (gl > 0.003) { Rr = gl + Rr * (1 - gl); G = gl + G * (1 - gl); B = gl + B * (1 - gl); A = gl + A * (1 - gl) }
      }

      // white keylines for contrast on dark backgrounds
      a = clamp01(0.5 + 1.1 * S - Math.abs(d - ringOuter)) * 0.92
      if (a > 0.002) { Rr = a + Rr * (1 - a); G = a + G * (1 - a); B = a + B * (1 - a); A = a + A * (1 - a) }
      a = clamp01(0.5 + 0.85 * S - Math.abs(d - ringInner)) * 0.55
      if (a > 0.002) { Rr = a + Rr * (1 - a); G = a + G * (1 - a); B = a + B * (1 - a); A = a + A * (1 - a) }

      data[p] = Math.round(B * 255)
      data[p + 1] = Math.round(G * 255)
      data[p + 2] = Math.round(Rr * 255)
      data[p + 3] = Math.round(A * 255)
    }

    // sparkles orbiting the ring
    const orbitT = t / 1700
    for (let k = 0; k < 3; k++) {
      const ang = orbitT * Math.PI * 2 * (k % 2 === 0 ? 1 : -1) + k * 2.1
      const rad = r + Math.sin(orbitT * 2.4 + k * 1.7) * R * 0.16
      const sx = half + Math.cos(ang) * rad
      const sy = half + Math.sin(ang) * rad
      const sr = (2.0 + 0.9 * Math.sin(orbitT * 3 + k)) * S
      const col = hslToRgb(hue + 30 + k * 38, 0.95, 0.68)
      const tw = clamp01(0.55 + 0.35 * Math.sin(orbitT * 4 + k * 2.3))
      this.canvas.fillCircle(sx, sy, Math.max(0.8, sr), col, tw)
      // a tiny four-point flare makes the dot read as a sparkle
      const flare = Math.max(2.5, sr) * 2.3
      const fw = Math.max(1, 0.8 * S)
      this.canvas.strokeLine(sx - flare, sy, sx + flare, sy, fw, col, tw * 0.35)
      this.canvas.strokeLine(sx, sy - flare, sx, sy + flare, fw, col, tw * 0.35)
    }

    // arrow cursor: gentle tap along its own axis
    const tapPhase = (t / 1500) % 1
    const tap = Math.pow(Math.max(0, Math.sin(tapPhase * Math.PI * 2)), 3)
    const bobX = Math.round(tap * 3.2 * S * 0.62)
    const bobY = Math.round(tap * 3.2 * S * 0.78)
    const ar = this.arrow
    const fillR = 0.94 + 0.06 * cr1, fillG = 0.94 + 0.06 * cg1, fillB = 0.94 + 0.06 * cb1
    for (let y = 0; y < ar.bh; y++) {
      const cy2 = ar.ay0 + y + bobY
      if (cy2 < 0 || cy2 >= size) continue
      for (let x = 0; x < ar.bw; x++) {
        const i = y * ar.bw + x
        const sf = ar.shadow[i], so = ar.outline[i], sfill = ar.fill[i]
        if (sf < 0.003 && so < 0.003 && sfill < 0.003) continue
        const cx2 = ar.ax0 + x + bobX
        if (cx2 < 0 || cx2 >= size) continue
        const p = (cy2 * size + cx2) * 4
        let dA = data[p + 3] / 255
        let dB = data[p] / 255, dG = data[p + 1] / 255, dR = data[p + 2] / 255
        const over = (rr, gg, bb, a) => {
          if (a <= 0.002) return
          dR = rr * a + dR * (1 - a); dG = gg * a + dG * (1 - a); dB = bb * a + dB * (1 - a); dA = a + dA * (1 - a)
        }
        over(0, 0, 0, sf) // shadow
        over(cr1, cg1, cb1, so) // coloured outline
        over(fillR, fillG, fillB, sfill) // near-white fill with a hint of the hue
        data[p] = Math.round(dB * 255)
        data[p + 1] = Math.round(dG * 255)
        data[p + 2] = Math.round(dR * 255)
        data[p + 3] = Math.round(dA * 255)
      }
    }
  }
}
