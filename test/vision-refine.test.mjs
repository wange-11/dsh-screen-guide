import test from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { cropAndZoomJpeg } from '../lib/vision-refine.js'

function sceneJpeg(width = 640, height = 400) {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 18; data[i + 1] = 24; data[i + 2] = 32; data[i + 3] = 255
  }
  // A small orange control on an otherwise dark screen, like a taskbar icon.
  for (let y = 178; y < 222; y++) for (let x = 298; x < 342; x++) {
    const i = (y * width + x) * 4
    data[i] = 240; data[i + 1] = 95; data[i + 2] = 30
  }
  return Buffer.from(jpeg.encode({ data, width, height }, 85).data).toString('base64')
}

test('cropAndZoomJpeg makes a centered 3x crop around the first-pass anchor', () => {
  const base = sceneJpeg()
  const res = cropAndZoomJpeg(base, { frameWidth: 640, frameHeight: 400, centerX: 310, centerY: 200 }, { zoom: 3, cropWidth: 200, cropHeight: 100, quality: 85 })
  assert.equal(res.width, 600)
  assert.equal(res.height, 300)
  assert.equal(res.zoom, 3)
  assert.deepEqual(res.crop, { x: 210, y: 150, w: 200, h: 100 })
  assert.ok(res.jpeg && res.jpeg !== base)
  const out = jpeg.decode(Buffer.from(res.jpeg, 'base64'), { useTArray: true })
  assert.equal(out.width, 600)
  assert.equal(out.height, 300)
  const at = (x, y) => { const i = (y * 600 + x) * 4; return [out.data[i], out.data[i + 1], out.data[i + 2]] }
  const icon = at((320 - 210) * 3 + 1, (200 - 150) * 3 + 1)
  assert.ok(icon[0] > 170 && icon[0] > icon[2] + 60, `expected orange icon at crop centre, got ${icon}`)
  const bg = at(60, 30)
  assert.ok(bg[0] < 90, `expected dark background outside the icon, got ${bg}`)
})

test('cropAndZoomJpeg clamps a crop near the edge to the image bounds', () => {
  const res = cropAndZoomJpeg(sceneJpeg(), { frameWidth: 640, frameHeight: 400, centerX: -100, centerY: -100 }, { zoom: 2, cropWidth: 200, cropHeight: 100, quality: 85 })
  assert.deepEqual(res.crop, { x: 0, y: 0, w: 200, h: 100 })
  assert.equal(res.width, 400)
  assert.equal(res.height, 200)
})
