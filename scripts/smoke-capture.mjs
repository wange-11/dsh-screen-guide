// Smoke test for the capture layer: grabs the virtual desktop, prints timings
// and writes out/capture.jpg + out/capture.png for eyeballing.
//   node scripts/smoke-capture.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { ScreenCapturer, encodeFrameJpeg, downscaleBgraToRgba } from '../helper/capture.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })

const cap = new ScreenCapturer()
console.log('metrics', JSON.stringify(cap.metrics()))

for (let i = 0; i < 3; i++) {
  const r = cap.diff()
  console.log(`diff#${i}`, 'diff=' + r.changed.toFixed(4), 'ms=' + r.ms.toFixed(1))
}

const t0 = performance.now()
const frame = cap.capture()
console.log('capture ms', (performance.now() - t0).toFixed(1), frame.width + 'x' + frame.height)

const t1 = performance.now()
const { jpeg: jpg, width: jw, height: jh } = encodeFrameJpeg(frame.bgra, frame.width, frame.height, { maxWidth: 1280, quality: 72 })
console.log('jpeg encode ms', (performance.now() - t1).toFixed(1), jw + 'x' + jh, (jpg.length / 1024).toFixed(0) + 'KB')
fs.writeFileSync(path.join(out, 'capture.jpg'), jpg)

const t2 = performance.now()
const { data, width: pw, height: ph } = downscaleBgraToRgba(frame.bgra, frame.width, frame.height, 1280)
const png = new PNG({ width: pw, height: ph })
png.data = data
fs.writeFileSync(path.join(out, 'capture.png'), PNG.sync.write(png, { colorType: 6 }))
console.log('png encode ms', (performance.now() - t2).toFixed(1))

cap.dispose()
