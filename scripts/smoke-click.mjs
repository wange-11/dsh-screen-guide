// Verifies caption button clicks end-to-end by moving the cursor onto the
// primary button and synthesising a left click.
//   node scripts/smoke-click.mjs

import { CaptionWindow } from '../helper/caption.js'
import { pumpMessages } from '../helper/windows.js'
import { SetCursorPos, GetCursorPos, mouse_event } from '../helper/win32.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clicks = []
const caption = new CaptionWindow({ onButton: (id) => clicks.push(id) })
const pump = setInterval(() => pumpMessages(), 30)
const before = { x: 0, y: 0 }
GetCursorPos(before)

try {
  caption.set({
    mode: 'hint', step: 1, total: 3,
    title: '点击「下一步」按钮测试点击事件',
    buttons: [{ id: 'next', label: '下一步', primary: true }, { id: 'stop', label: '停止' }],
  })
  await sleep(300)
  const hit = caption.hitRects.find((r) => r.id === 'next')
  if (!hit) throw new Error('no hit rect for next button')
  const px = caption.win.x + hit.x + Math.round(hit.w / 2)
  const py = caption.win.y + hit.y + Math.round(hit.h / 2)
  console.log('clicking at', px, py, 'window at', caption.win.x, caption.win.y, 'hit', JSON.stringify(hit))
  SetCursorPos(px, py)
  await sleep(150)
  mouse_event(0x0002, 0, 0, 0, 0)
  await sleep(60)
  mouse_event(0x0004, 0, 0, 0, 0)
  await sleep(300)
  console.log('clicks:', JSON.stringify(clicks))
} finally {
  SetCursorPos(before.x, before.y)
  clearInterval(pump)
  caption.destroy()
}
console.log(clicks.includes('next') ? 'CLICK_OK' : 'CLICK_FAIL')
process.exit(0)
