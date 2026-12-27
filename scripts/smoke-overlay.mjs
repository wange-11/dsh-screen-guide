// Visual smoke test for the overlay layer: shows the ring + caption over the
// live desktop, captures the screen and writes out/overlay-*.jpg for eyeballing.
//   node scripts/smoke-overlay.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ScreenCapturer, encodeFrameJpeg } from '../helper/capture.js'
import { GuideCursor } from '../helper/cursor.js'
import { CaptionWindow } from '../helper/caption.js'
import { pumpMessages } from '../helper/windows.js'
import { PNG } from 'pngjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })

const cap = new ScreenCapturer()
const metrics = cap.metrics()
const primary = metrics.primary

const ring = new GuideCursor({ radius: 44 })
const caption = new CaptionWindow({ onButton: (id) => console.log('[click]', id) })
const pump = setInterval(() => pumpMessages(), 50)

function shot(name) {
  const frame = cap.capture()
  const { jpeg } = encodeFrameJpeg(frame.bgra, frame.width, frame.height, { maxWidth: 1280, quality: 80 })
  fs.writeFileSync(path.join(out, name), jpeg)
  console.log('wrote', name)
}

function cropPng(frame, cx, cy, cw, ch, name) {
  const x0 = Math.max(0, Math.min(frame.width - 1, cx))
  const y0 = Math.max(0, Math.min(frame.height - 1, cy))
  const w = Math.min(cw, frame.width - x0)
  const h = Math.min(ch, frame.height - y0)
  const png = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * frame.width + (x0 + x)) * 4
      const d = (y * w + x) * 4
      png.data[d] = frame.bgra[s + 2]
      png.data[d + 1] = frame.bgra[s + 1]
      png.data[d + 2] = frame.bgra[s]
      png.data[d + 3] = 255
    }
  }
  fs.writeFileSync(path.join(out, name), PNG.sync.write(png))
  console.log('wrote', name)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  ring.show(Math.round(primary.width * 0.5), Math.round(primary.height * 0.42))
  caption.set({
    mode: 'hint',
    step: 2,
    total: 5,
    title: '点圆圈位置，勾选 Add Python to PATH',
    why: '勾上后，命令行里能直接运行 python 和 pip',
    keysLabel: '也可以按',
    keys: ['Win', 'I'],
    buttons: [
      { id: 'next', label: '下一步', primary: true },
      { id: 'retry', label: '重来' },
      { id: 'stop', label: '停止' },
    ],
  })
  await sleep(700)
  shot('overlay-hint.jpg')
  {
    const f = cap.capture()
    const m = 24
    cropPng(f, caption.winX - m, caption.winY - m, caption.winW + m * 2, caption.winH + m * 2, 'crop-caption.png')
    cropPng(f, Math.round(primary.width * 0.5) - 170, Math.round(primary.height * 0.42) - 170, 340, 340, 'crop-ring.png')
  }

  // capture the cursor at three different moments to see the hue cycle + tap bob
  for (let i = 0; i < 3; i++) {
    await sleep(700)
    const f = cap.capture()
    cropPng(f, Math.round(primary.width * 0.5) - 170, Math.round(primary.height * 0.42) - 170, 340, 340, `crop-cursor-${i}.png`)
  }

  caption.set({ mode: 'thinking', title: '正在思考步骤' })
  await sleep(800)
  shot('overlay-thinking.jpg')
} finally {
  clearInterval(pump)
  caption.destroy()
  ring.destroy()
  cap.dispose()
}
console.log('done')
process.exit(0)
