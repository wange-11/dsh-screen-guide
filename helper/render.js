// 2D rendering primitives for the helper's layered windows: a tiny premultiplied
// BGRA canvas (rounded rects, circles, text masks) plus a GDI-backed text
// rasterizer. Everything here is synchronous and allocation-light; the ring
// animates at ~30 fps and the caption recomposes only when its content changes.

import {
  CreateCompatibleDC, DeleteDC, CreateDIBSection, SelectObject, DeleteObject,
  CreateFontW, SetTextColor, SetBkColor, SetBkMode, DrawTextW, GdiFlush, koffi,
  readBytes, writeBytes,
} from './win32.js'

const DT = {
  LEFT: 0x0000,
  CENTER: 0x0001,
  RIGHT: 0x0002,
  VCENTER: 0x0004,
  WORDBREAK: 0x0010,
  SINGLELINE: 0x0020,
  NOCLIP: 0x0100,
  NOPREFIX: 0x0800,
  CALCRECT: 0x0400,
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Signed distance to a rounded rectangle (negative inside). */
export function roundRectSdf(px, py, x, y, w, h, r) {
  const cx = x + w / 2
  const cy = y + h / 2
  const qx = Math.abs(px - cx) - (w / 2 - r)
  const qy = Math.abs(py - cy) - (h / 2 - r)
  const ox = Math.max(qx, 0)
  const oy = Math.max(qy, 0)
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r
}

export class Canvas {
  constructor(width, height) {
    this.width = width
    this.height = height
    // Premultiplied BGRA, ready for UpdateLayeredWindow.
    this.data = new Uint8Array(width * height * 4)
  }

  /** Blend one premultiplied source pixel over the canvas. */
  _blend(i, b, g, r, a) {
    const d = this.data
    const inv = 1 - a
    d[i] = Math.round(b * a + d[i] * inv)
    d[i + 1] = Math.round(g * a + d[i + 1] * inv)
    d[i + 2] = Math.round(r * a + d[i + 2] * inv)
    d[i + 3] = Math.round(255 * a + d[i + 3] * inv)
  }

  /** Fill a rounded rectangle. `color` is [r, g, b] in 0..255. */
  fillRoundRect(x, y, w, h, radius, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x - 1))
    const y0 = Math.max(0, Math.floor(y - 1))
    const x1 = Math.min(this.width, Math.ceil(x + w + 1))
    const y1 = Math.min(this.height, Math.ceil(y + h + 1))
    const [r, g, b] = color
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const d = roundRectSdf(px + 0.5, py + 0.5, x, y, w, h, radius)
        const cov = clamp01(0.5 - d) * alpha
        if (cov <= 0) continue
        this._blend((py * this.width + px) * 4, b, g, r, cov)
      }
    }
  }

  /** Stroke a rounded rectangle with a line of `width` centred on the edge. */
  strokeRoundRect(x, y, w, h, radius, color, alpha = 1, width = 1) {
    const half = width / 2
    const x0 = Math.max(0, Math.floor(x - half - 1))
    const y0 = Math.max(0, Math.floor(y - half - 1))
    const x1 = Math.min(this.width, Math.ceil(x + w + half + 1))
    const y1 = Math.min(this.height, Math.ceil(y + h + half + 1))
    const [r, g, b] = color
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const d = roundRectSdf(px + 0.5, py + 0.5, x, y, w, h, radius)
        const cov = clamp01(0.5 + half - Math.abs(d)) * alpha
        if (cov <= 0) continue
        this._blend((py * this.width + px) * 4, b, g, r, cov)
      }
    }
  }

  /** Fill a circle. */
  fillCircle(cx, cy, radius, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(cx - radius - 1))
    const y0 = Math.max(0, Math.floor(cy - radius - 1))
    const x1 = Math.min(this.width, Math.ceil(cx + radius + 1))
    const y1 = Math.min(this.height, Math.ceil(cy + radius + 1))
    const [r, g, b] = color
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - radius
        const cov = clamp01(0.5 - d) * alpha
        if (cov <= 0) continue
        this._blend((py * this.width + px) * 4, b, g, r, cov)
      }
    }
  }

  /** Stroke a line segment with round caps (used for check marks, glints). */
  strokeLine(x1, y1, x2, y2, width, color, alpha = 1) {
    const r = width / 2
    const sx = x2 - x1, sy = y2 - y1
    const len2 = sx * sx + sy * sy
    const [cr, cg, cb] = color
    const x0 = Math.max(0, Math.floor(Math.min(x1, x2) - r - 1))
    const y0 = Math.max(0, Math.floor(Math.min(y1, y2) - r - 1))
    const x1b = Math.min(this.width, Math.ceil(Math.max(x1, x2) + r + 1))
    const y1b = Math.min(this.height, Math.ceil(Math.max(y1, y2) + r + 1))
    for (let py = y0; py < y1b; py++) {
      for (let px = x0; px < x1b; px++) {
        const qx = px + 0.5 - x1, qy = py + 0.5 - y1
        let t = len2 > 0 ? (qx * sx + qy * sy) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const dx = qx - t * sx, dy = qy - t * sy
        const cov = clamp01(0.5 + r - Math.sqrt(dx * dx + dy * dy)) * alpha
        if (cov <= 0) continue
        this._blend((py * this.width + px) * 4, cb, cg, cr, cov)
      }
    }
  }

  /** Composite another premultiplied canvas onto this one at (dx, dy). */
  blit(src, dx, dy) {
    const x0 = Math.max(0, dx), y0 = Math.max(0, dy)
    const x1 = Math.min(this.width, dx + src.width)
    const y1 = Math.min(this.height, dy + src.height)
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const si = ((py - dy) * src.width + (px - dx)) * 4
        const a = src.data[si + 3] / 255
        if (a <= 0) continue
        const di = (py * this.width + px) * 4
        const inv = 1 - a
        this.data[di] = Math.min(255, Math.round(src.data[si] + this.data[di] * inv))
        this.data[di + 1] = Math.min(255, Math.round(src.data[si + 1] + this.data[di + 1] * inv))
        this.data[di + 2] = Math.min(255, Math.round(src.data[si + 2] + this.data[di + 2] * inv))
        this.data[di + 3] = Math.min(255, Math.round(src.data[si + 3] + this.data[di + 3] * inv))
      }
    }
  }

  /** Composite a single-channel coverage mask (0..255) tinted with `color`. */
  drawMask(mask, mw, mh, dx, dy, color, alpha = 1) {
    const [r, g, b] = color
    const x0 = Math.max(0, dx)
    const y0 = Math.max(0, dy)
    const x1 = Math.min(this.width, dx + mw)
    const y1 = Math.min(this.height, dy + mh)
    for (let py = y0; py < y1; py++) {
      let mi = (py - dy) * mw + (x0 - dx)
      for (let px = x0; px < x1; px++, mi++) {
        const cov = (mask[mi] / 255) * alpha
        if (cov <= 0.004) continue
        this._blend((py * this.width + px) * 4, b, g, r, cov)
      }
    }
  }
}

/** GDI text rasterizer: white text on black DIB, R channel becomes coverage. */
export class TextRasterizer {
  constructor() {
    this.dc = CreateCompatibleDC(0)
    this.maxW = 1100
    this.maxH = 420
    this.bmi = {
      biSize: 40, biWidth: this.maxW, biHeight: -this.maxH, biPlanes: 1, biBitCount: 32,
      biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0,
    }
    const bits = [0]
    this.hbmp = CreateDIBSection(this.dc, this.bmi, 0, bits, 0, 0)
    if (!this.hbmp || !bits[0]) throw new Error('TextRasterizer: CreateDIBSection failed')
    this.bits = bits[0]
    this.prev = SelectObject(this.dc, this.hbmp)
    SetBkMode(this.dc, 1) // TRANSPARENT
    SetBkColor(this.dc, 0)
    SetTextColor(this.dc, 0x00ffffff)
    this.fonts = new Map()
    this.cache = new Map()
  }

  _font({ size = 14, weight = 400, family = 'Microsoft YaHei UI' }) {
    const key = `${family}|${size}|${weight}`
    let h = this.fonts.get(key)
    if (h) return h
    // DEFAULT_CHARSET 1, OUT_DEFAULT_PRECIS 0, CLIP_DEFAULT_PRECIS 0,
    // ANTIALIASED_QUALITY 4, DEFAULT_PITCH|FF_DONTCARE 0
    h = CreateFontW(-Math.round(size), 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, 4, 0, family)
    if (!h) throw new Error('CreateFontW failed: ' + family)
    this.fonts.set(key, h)
    return h
  }

  _flags(align) {
    return (align === 'center' ? DT.CENTER : align === 'right' ? DT.RIGHT : DT.LEFT) | DT.NOPREFIX
  }

  /** Measure text. With maxWidth > 0 the text wraps and height reflects wrapping. */
  measure(text, { size = 14, weight = 400, family = 'Microsoft YaHei UI', maxWidth = 0, singleLine = false } = {}) {
    const font = this._font({ size, weight, family })
    SelectObject(this.dc, font)
    const rect = { left: 0, top: 0, right: maxWidth > 0 ? Math.round(maxWidth) : 0, bottom: 0 }
    const flags = this._flags('left') | DT.CALCRECT | (singleLine || maxWidth <= 0 ? DT.SINGLELINE : DT.WORDBREAK)
    DrawTextW(this.dc, text, -1, rect, flags)
    return { width: Math.max(0, rect.right - rect.left), height: Math.max(0, rect.bottom - rect.top) }
  }

  /** Rasterize text into a cached coverage mask. */
  rasterize(text, opts = {}) {
    const { size = 14, weight = 400, family = 'Microsoft YaHei UI', maxWidth = 0, singleLine = false } = opts
    const key = `${family}|${size}|${weight}|${maxWidth}|${singleLine}|${text}`
    const hit = this.cache.get(key)
    if (hit) return hit

    const { width, height } = this.measure(text, opts)
    const w = Math.max(1, width + 2)
    const h = Math.max(1, height + 2)
    if (w > this.maxW || h > this.maxH) throw new Error(`text too large to rasterize (${w}x${h})`)

    // Clear the region we are about to draw into.
    const rowBytes = w * 4
    let view = readBytes(this.bits, this.maxW * this.maxH * 4)
    for (let y = 0; y < h; y++) view.fill(0, y * this.maxW * 4, y * this.maxW * 4 + rowBytes)
    writeBytes(this.bits, view)
    GdiFlush()

    const font = this._font({ size, weight, family })
    SelectObject(this.dc, font)
    const rect = { left: 1, top: 1, right: 1 + w, bottom: 1 + h }
    const flags = this._flags('left') | DT.NOCLIP | (singleLine || maxWidth <= 0 ? DT.SINGLELINE : DT.WORDBREAK)
    DrawTextW(this.dc, text, -1, rect, flags)
    GdiFlush()

    // Re-read after GDI has drawn (readBytes is a copy, not a live view).
    view = readBytes(this.bits, this.maxW * this.maxH * 4)
    const mask = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      const src = y * this.maxW * 4
      const dst = y * w
      for (let x = 0; x < w; x++) {
        // R channel of white-on-black text is the coverage.
        mask[dst + x] = view[src + x * 4 + 2]
      }
    }
    const out = { width, height, w, h, mask }
    this.cache.set(key, out)
    return out
  }

  dispose() {
    try { SelectObject(this.dc, this.prev); DeleteObject(this.hbmp); DeleteDC(this.dc) } catch {}
    for (const h of this.fonts.values()) { try { DeleteObject(h) } catch {} }
    this.fonts.clear()
    this.cache.clear()
  }
}
