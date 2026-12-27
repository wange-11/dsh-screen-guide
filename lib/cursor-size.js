// Size the highlight ring to the control it is pointing at.
//
// OCR and vision anchors carry a physical-pixel bounding box. A fixed ring is
// often too wide for a tiny taskbar icon and too tight for a large button, so
// derive the logical-pixel radius from the box's half diagonal plus a small
// breathing gap. Point-only anchors (no usable box) keep the configured
// base radius. Values are clamped to the same 24–96 logical range as the
// settings so a very large box cannot create an expensive, screen-sized
// overlay (render cost rises with the square of the radius).

export const DEFAULT_RING_RADIUS = 44
export const MIN_RING_RADIUS = 24
export const MAX_RING_RADIUS = 96

function clampRadius(n) {
  return Math.max(MIN_RING_RADIUS, Math.min(MAX_RING_RADIUS, n))
}

/**
 * Pick the logical-pixel ring radius for an anchor.
 * @param {{rect?: {w:number,h:number}|null}} anchor
 * @param {{baseRadius?: number, scale?: number}} [options]
 *   baseRadius is the configured baseline (44 means no scaling). Ring sizes
 *   are fitted at CSS/logical pixels; `scale` converts the physical-pixel
 *   `rect` to that unit (1.5 at 150% Windows scaling).
 */
export function cursorRadiusFor(anchor, { baseRadius = DEFAULT_RING_RADIUS, scale = 1 } = {}) {
  const n = Number(baseRadius)
  const base = clampRadius(Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_RING_RADIUS)
  const rect = anchor && anchor.rect
  const w = Number(rect && rect.w)
  const h = Number(rect && rect.h)
  const s = Number(scale)
  if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h) || !(s > 0) || !Number.isFinite(s)) return base
  const lw = w / s
  const lh = h / s
  const gap = Math.max(8, Math.min(16, Math.max(lw, lh) * 0.1))
  const fitted = Math.hypot(lw, lh) / 2 + gap
  // Config stays a real tuning knob: its default 44 is the 1x basis, and a
  // larger/smaller setting scales every fitted ring proportionally.
  return clampRadius(Math.round(fitted * (base / DEFAULT_RING_RADIUS)))
}
