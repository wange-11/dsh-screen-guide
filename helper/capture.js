// Screen capture for the helper: GDI BitBlt of the virtual desktop into a
// top-down 32-bit DIB, a cheap downscaled fingerprint for change detection,
// and JPEG encoding (downscaled) for vision-model calls.

import jpeg from 'jpeg-js'
import {
  koffi, GetDC, ReleaseDC, GetSystemMetrics, SM, ROP, DIB_RGB_COLORS, BI_RGB,
  CreateCompatibleDC, DeleteDC, CreateDIBSection, SelectObject, DeleteObject,
  BitBlt, StretchBlt, SetStretchBltMode, GdiFlush, initDpi,
} from './win32.js'

const THUMB_W = 40
const THUMB_H = 24

export function createDib(hdc, width, height) {
  const bmi = {
    biSize: 40,
    biWidth: width,
    biHeight: -height, // top-down
    biPlanes: 1,
    biBitCount: 32,
    biCompression: BI_RGB,
    biSizeImage: 0,
    biXPelsPerMeter: 0,
    biYPelsPerMeter: 0,
    biClrUsed: 0,
    biClrImportant: 0,
  }
  const bits = [0]
  const hbmp = CreateDIBSection(hdc, bmi, DIB_RGB_COLORS, bits, 0, 0)
  if (!hbmp || !bits[0]) throw new Error('CreateDIBSection failed')
  return { hbmp, bits: bits[0], width, height }
}

export class ScreenCapturer {
  constructor() {
    initDpi()
    this.screenDc = GetDC(0)
    if (!this.screenDc) throw new Error('GetDC(NULL) failed')
    this.vx = GetSystemMetrics(SM.XVIRTUALSCREEN)
    this.vy = GetSystemMetrics(SM.YVIRTUALSCREEN)
    this.vw = GetSystemMetrics(SM.CXVIRTUALSCREEN) || GetSystemMetrics(SM.CXSCREEN)
    this.vh = GetSystemMetrics(SM.CYVIRTUALSCREEN) || GetSystemMetrics(SM.CYSCREEN)
    this.primaryW = GetSystemMetrics(SM.CXSCREEN)
    this.primaryH = GetSystemMetrics(SM.CYSCREEN)

    // Full-resolution DIB reused across captures.
    this.memDc = CreateCompatibleDC(this.screenDc)
    this.full = createDib(this.memDc, this.vw, this.vh)
    this.fullPrev = SelectObject(this.memDc, this.full.hbmp)

    // Tiny DIB for fingerprints (stretch-blitted with HALFTONE).
    this.thumbDc = CreateCompatibleDC(this.screenDc)
    this.thumb = createDib(this.thumbDc, THUMB_W, THUMB_H)
    this.thumbPrev = SelectObject(this.thumbDc, this.thumb.hbmp)
    SetStretchBltMode(this.thumbDc, ROP.HALFTONE)

    this.prevLuma = null
    this.lastCaptureAt = 0
    this.lastDiff = 1
  }

  metrics() {
    return {
      virtual: { x: this.vx, y: this.vy, width: this.vw, height: this.vh },
      primary: { width: this.primaryW, height: this.primaryH },
    }
  }

  /** BitBlt the virtual desktop into the full DIB. Returns ms spent. */
  _grab() {
    const t0 = performance.now()
    const ok = BitBlt(this.memDc, 0, 0, this.vw, this.vh, this.screenDc, this.vx, this.vy, ROP.SRCCOPY | ROP.CAPTUREBLT)
    GdiFlush()
    if (!ok) throw new Error('BitBlt failed')
    this.lastCaptureAt = Date.now()
    return performance.now() - t0
  }

  /**
   * Cheap change detection: stretch the fresh full DIB down to 40x24, compare
   * luminance with the previous fingerprint. Returns { changed, diff, ms }.
   */
  diff() {
    const t0 = performance.now()
    this._grab()
    StretchBlt(this.thumbDc, 0, 0, THUMB_W, THUMB_H, this.memDc, 0, 0, this.vw, this.vh, ROP.SRCCOPY)
    GdiFlush()
    const view = new Uint8Array(koffi.view(this.thumb.bits, THUMB_W * THUMB_H * 4))
    const luma = new Float32Array(THUMB_W * THUMB_H)
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      // BGRA -> luminance
      luma[i] = 0.114 * view[p] + 0.587 * view[p + 1] + 0.299 * view[p + 2]
    }
    let diff = 1
    if (this.prevLuma) {
      let sum = 0
      for (let i = 0; i < luma.length; i++) sum += Math.abs(luma[i] - this.prevLuma[i])
      diff = sum / luma.length / 255
    }
    this.prevLuma = luma
    this.lastDiff = diff
    return { changed: diff, ms: performance.now() - t0 }
  }

  /** Copy the last grabbed frame out of the DIB as a BGRA Buffer. */
  copyFrame() {
    const bytes = this.vw * this.vh * 4
    const src = new Uint8Array(koffi.view(this.full.bits, bytes))
    return { width: this.vw, height: this.vh, x: this.vx, y: this.vy, bgra: Buffer.from(src) }
  }

  /** Capture + copy in one call. */
  capture() {
    const ms = this._grab()
    return { ...this.copyFrame(), ms }
  }

  dispose() {
    try { SelectObject(this.memDc, this.fullPrev); DeleteObject(this.full.hbmp); DeleteDC(this.memDc) } catch {}
    try { SelectObject(this.thumbDc, this.thumbPrev); DeleteObject(this.thumb.hbmp); DeleteDC(this.thumbDc) } catch {}
    try { ReleaseDC(0, this.screenDc) } catch {}
  }
}

/** Area-average downscale of a BGRA buffer to RGBA at most `maxWidth` wide. */
export function downscaleBgraToRgba(bgra, width, height, maxWidth = 1280) {
  const scale = Math.min(1, maxWidth / width)
  const dw = Math.max(1, Math.round(width * scale))
  const dh = Math.max(1, Math.round(height * scale))
  const out = Buffer.allocUnsafe(dw * dh * 4)
  if (scale === 1) {
    for (let i = 0, p = 0; i < out.length; i += 4, p += 4) {
      out[i] = bgra[p + 2]; out[i + 1] = bgra[p + 1]; out[i + 2] = bgra[p]; out[i + 3] = 255
    }
    return { data: out, width: dw, height: dh }
  }
  const sx = width / dw
  const sy = height / dh
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * sy)
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy))
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * sx)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx))
      let b = 0, g = 0, r = 0, n = 0
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * width + x0) * 4
        for (let xx = x0; xx < x1; xx++, p += 4) {
          b += bgra[p]; g += bgra[p + 1]; r += bgra[p + 2]; n++
        }
      }
      const o = (y * dw + x) * 4
      out[o] = (r / n) | 0; out[o + 1] = (g / n) | 0; out[o + 2] = (b / n) | 0; out[o + 3] = 255
    }
  }
  return { data: out, width: dw, height: dh }
}

/** Encode a BGRA frame to JPEG (downscaled to maxWidth). */
export function encodeFrameJpeg(bgra, width, height, { maxWidth = 1280, quality = 72 } = {}) {
  const { data, width: dw, height: dh } = downscaleBgraToRgba(bgra, width, height, maxWidth)
  const encoded = jpeg.encode({ data, width: dw, height: dh }, quality)
  return { jpeg: Buffer.from(encoded.data), width: dw, height: dh }
}
