import test from 'node:test'
import assert from 'node:assert/strict'
import { Canvas, roundRectSdf } from '../helper/render.js'
import { hslToRgb } from '../helper/cursor.js'

const px = (c, x, y) => Array.from(c.data.subarray((y * c.width + x) * 4, (y * c.width + x) * 4 + 4))

test('roundRectSdf is negative inside a rounded rect and zero on its edge', () => {
  assert.ok(roundRectSdf(5, 5, 0, 0, 10, 10, 3) < 0)
  assert.ok(roundRectSdf(0, 0, 0, 0, 10, 10, 3) > 0)
  assert.ok(Math.abs(roundRectSdf(10, 5, 0, 0, 10, 10, 3)) < 1e-9)
})

test('Canvas.strokeLine draws an antialiased round-capped segment', () => {
  const c = new Canvas(32, 20)
  c.strokeLine(8, 10, 24, 10, 4, [255, 0, 0], 1)
  assert.deepEqual(px(c, 16, 10), [0, 0, 255, 255])
  assert.ok(px(c, 8, 8)[3] > 200, 'round cap covers the half width')
  assert.equal(px(c, 5, 10)[3], 0)
  assert.equal(px(c, 16, 7)[3], 0)
  const half = new Canvas(32, 20)
  half.strokeLine(8, 10, 24, 10, 4, [0, 0, 255], 0.5)
  assert.equal(px(half, 16, 10)[3], 128)
})

test('Canvas.blit composites premultiplied pixels at an offset and clips', () => {
  const dst = new Canvas(4, 4)
  for (let i = 0; i < 16; i++) { dst.data[i * 4] = 255; dst.data[i * 4 + 3] = 255 }
  const src = new Canvas(2, 2)
  src.data.set([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255])
  dst.blit(src, 3, 3)
  assert.deepEqual(px(dst, 3, 3), [0, 0, 255, 255])
  assert.deepEqual(px(dst, 2, 3), [255, 0, 0, 255])
  dst.blit(src, -1, 0)
  assert.deepEqual(px(dst, 0, 0), [0, 255, 0, 255]) // src(1,0)
  assert.deepEqual(px(dst, 0, 1), [255, 255, 255, 255]) // src(1,1)
  assert.deepEqual(px(dst, 1, 0), [255, 0, 0, 255]) // untouched background
})

test('Canvas.blit alpha-blends over existing pixels', () => {
  const d = new Canvas(1, 1)
  d.data.set([255, 0, 0, 255])
  const s = new Canvas(1, 1)
  s.data.set([0, 0, 255, 128])
  d.blit(s, 0, 0)
  assert.deepEqual(Array.from(d.data), [127, 0, 255, 255])
})

test('hslToRgb sweeps distinct colors for the aurora palette', () => {
  assert.deepEqual(hslToRgb(0, 1, 0.5), [255, 0, 0])
  assert.deepEqual(hslToRgb(120, 1, 0.5), [0, 255, 0])
  assert.deepEqual(hslToRgb(240, 1, 0.5), [0, 0, 255])
  assert.deepEqual(hslToRgb(-120, 1, 0.5), [0, 0, 255])
  const distinct = new Set([0, 60, 120, 180, 240, 300].map((h) => hslToRgb(h, 0.88, 0.58).join(',')))
  assert.equal(distinct.size, 6)
})
