import test from 'node:test'
import assert from 'node:assert/strict'
import { cursorRadiusFor, DEFAULT_RING_RADIUS, MIN_RING_RADIUS, MAX_RING_RADIUS } from '../lib/cursor-size.js'

test('cursorRadiusFor fits the ring to an anchor box and converts DPI-scaled pixels', () => {
  assert.equal(cursorRadiusFor(null), DEFAULT_RING_RADIUS)
  assert.equal(cursorRadiusFor({ x: 10, y: 20 }), DEFAULT_RING_RADIUS) // point-only vision anchor
  assert.equal(cursorRadiusFor({ rect: { x: 0, y: 0, w: 48, h: 28 } }), 36)
  assert.equal(cursorRadiusFor({ rect: { x: 0, y: 0, w: 48, h: 28 } }, { scale: 1.5 }), 27)
  assert.equal(cursorRadiusFor({ rect: { x: 0, y: 0, w: 120, h: 48 } }, { scale: 1.5 }), 51)
})

test('cursorRadiusFor keeps the configured baseline proportional and clamps extremes', () => {
  const box = { rect: { x: 0, y: 0, w: 48, h: 28 } }
  assert.equal(cursorRadiusFor(box, { scale: 1.5, baseRadius: 60 }), 36) // 26.5 logical at the 44 baseline × 60/44
  assert.equal(cursorRadiusFor(box), cursorRadiusFor(box, { baseRadius: 44 }))
  assert.equal(cursorRadiusFor({ rect: { w: 4, h: 4 } }), MIN_RING_RADIUS)
  assert.equal(cursorRadiusFor({ rect: { w: 2000, h: 1200 } }), MAX_RING_RADIUS)
  assert.equal(cursorRadiusFor(box, { scale: 0 }), DEFAULT_RING_RADIUS) // missing DPI info falls back safely
  assert.equal(cursorRadiusFor({ rect: { w: 0, h: 28 } }), DEFAULT_RING_RADIUS)
})
