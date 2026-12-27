// Zoom into a small region around a first-pass vision anchor before asking
// the model to locate the control again. The decision model is good at semantics but
// its normalized point can drift a few dozen pixels on a dense taskbar; a
// tightly framed 3x crop makes the real target edges much easier to see.

import jpeg from 'jpeg-js'

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)) }

/**
 * Crop a jpeg around centreX/centreY (both in captured-frame pixels), zoom
 * with nearest-neighbour sampling, and return a new jpeg plus the crop box.
 * The crop and returned dimensions are in decoded jpeg pixels, because that
 * is what the vision model and normalizeFallback see.
 */
export function cropAndZoomJpeg(jpegBase64, { frameWidth, frameHeight, centerX, centerY } = {}, { zoom = 3, cropWidth = 360, cropHeight = 240, quality = 85 } = {}) {
  if (typeof jpegBase64 !== 'string' || !jpegBase64) throw new Error('missing jpeg for vision refine')
  const img = jpeg.decode(Buffer.from(jpegBase64, 'base64'), { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 120 })
  if (!img || !img.width || !img.height) throw new Error('could not decode jpeg for vision refine')
  const fw = Number(frameWidth) > 0 ? Number(frameWidth) : img.width
  const fh = Number(frameHeight) > 0 ? Number(frameHeight) : img.height
  const z = Math.round(clamp(Number(zoom) || 3, 2, 6))
  const cw = Math.round(clamp(Number(cropWidth) || 360, 32, img.width))
  const ch = Math.round(clamp(Number(cropHeight) || 240, 32, img.height))
  const cx = clamp((Number(centerX) || 0) / fw * img.width, 0, img.width)
  const cy = clamp((Number(centerY) || 0) / fh * img.height, 0, img.height)
  const x0 = Math.round(clamp(cx - cw / 2, 0, img.width - cw))
  const y0 = Math.round(clamp(cy - ch / 2, 0, img.height - ch))
  const dw = cw * z
  const dh = ch * z
  const out = Buffer.alloc(dw * dh * 4)
  for (let dy = 0; dy < dh; dy += 1) {
    const sy = y0 + Math.floor(dy / z)
    for (let dx = 0; dx < dw; dx += 1) {
      const sx = x0 + Math.floor(dx / z)
      const si = (sy * img.width + sx) * 4
      const di = (dy * dw + dx) * 4
      out[di] = img.data[si]
      out[di + 1] = img.data[si + 1]
      out[di + 2] = img.data[si + 2]
      out[di + 3] = img.data[si + 3]
    }
  }
  const encoded = jpeg.encode({ data: out, width: dw, height: dh }, clamp(quality, 40, 100))
  return { jpeg: Buffer.from(encoded.data).toString('base64'), width: dw, height: dh, crop: { x: x0, y: y0, w: cw, h: ch }, zoom: z }
}
