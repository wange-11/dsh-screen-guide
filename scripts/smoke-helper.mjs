// End-to-end smoke test for the helper process: spawns helper/index.js, walks
// through the protocol (init, capture, OCR, overlay, caption, foreground) and
// prints timings. Saves out/helper-overlay.jpg for visual inspection.
//   node scripts/smoke-helper.mjs

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })

const child = spawn(process.execPath, [path.join(root, 'helper', 'index.js')], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
})
let buf = ''
let seq = 0
const waiters = new Map()
const events = []
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    let msg
    try { msg = JSON.parse(line) } catch { console.log('[bad line]', line.slice(0, 120)); continue }
    if (msg.id !== undefined && waiters.has(msg.id)) {
      const w = waiters.get(msg.id)
      waiters.delete(msg.id)
      w(msg)
    } else if (msg.event) {
      events.push(msg)
    }
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (d) => process.stderr.write('[helper] ' + d))
const call = (req, timeoutMs = 30000) => new Promise((resolve, reject) => {
  const id = ++seq
  waiters.set(id, resolve)
  child.stdin.write(JSON.stringify({ id, ...req }) + '\n')
  setTimeout(() => { if (waiters.delete(id)) reject(new Error('timeout: ' + req.cmd)) }, timeoutMs)
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  console.log('ping ->', JSON.stringify(await call({ cmd: 'ping' })))
  const init = await call({ cmd: 'init', config: { pauseHotkey: 'Ctrl+Alt+P', ringRadius: 44, accent: '#ff5a1f' } })
  console.log('init ->', JSON.stringify(init))
  const info = await call({ cmd: 'info' })
  console.log('info -> scale', info.scale, 'metrics', JSON.stringify(info.metrics), 'ocr', JSON.stringify(info.ocr && { ok: info.ocr.ok, lang: info.ocr.engineLanguage }))
  console.log('foreground ->', JSON.stringify(info.foreground))

  const d1 = await call({ cmd: 'capture-diff' })
  const d2 = await call({ cmd: 'capture-diff' })
  console.log('diff#1', JSON.stringify(d1), 'diff#2', JSON.stringify(d2))

  const frame = await call({ cmd: 'capture-frame', jpeg: true, maxWidth: 1280, quality: 72 })
  console.log('frame ->', frame.width + 'x' + frame.height, 'ms', frame.ms?.toFixed?.(1), 'captureMs', frame.captureMs?.toFixed?.(1), 'jpegMs', frame.jpegMs?.toFixed?.(1), 'jpegKB', Math.round(frame.jpeg.length * 0.75 / 1024))
  fs.writeFileSync(path.join(out, 'helper-frame.jpg'), Buffer.from(frame.jpeg, 'base64'))

  const ocr = await call({ cmd: 'ocr' })
  console.log('ocr -> ok', ocr.ok, 'ms', ocr.ms, 'totalMs', ocr.totalMs?.toFixed?.(1), 'lines', ocr.lines?.length)
  if (ocr.ok) for (const l of ocr.lines.slice(0, 8)) console.log('   ', JSON.stringify(l.text), `${l.x},${l.y} ${l.w}x${l.h}`)

  const primary = info.metrics.primary
  await call({ cmd: 'overlay-show', x: Math.round(primary.width * 0.62), y: Math.round(primary.height * 0.35) })
  const capResp = await call({ cmd: 'caption-show', state: {
    mode: 'hint', step: 1, total: 4,
    title: '点这里，打开「高级系统设置」',
    why: '后面的步骤需要在这里改环境变量',
    keysLabel: '或按', keys: ['Win', 'R'],
    buttons: [{ id: 'next', label: '下一步', primary: true }, { id: 'retry', label: '重来' }, { id: 'stop', label: '停止' }],
  } })
  console.log('caption ->', JSON.stringify(capResp))
  await sleep(600)
  const shot = await call({ cmd: 'capture-frame', jpeg: true, maxWidth: 1280, quality: 82 })
  fs.writeFileSync(path.join(out, 'helper-overlay.jpg'), Buffer.from(shot.jpeg, 'base64'))
  console.log('overlay shot saved')

  await call({ cmd: 'overlay-hide' })
  await call({ cmd: 'caption-hide' })
  await call({ cmd: 'shutdown' })
  await sleep(200)
  console.log('events:', JSON.stringify(events))
} catch (err) {
  console.error('FAILED', err)
  try { child.kill() } catch {}
  process.exit(1)
}
process.exit(0)
