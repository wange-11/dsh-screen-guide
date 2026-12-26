// Smoke test for the OCR worker: captures the screen to a raw BGRA file, then
// asks helper/ocr-worker.py to recognise it and prints timings + sample lines.
//   node scripts/smoke-ocr.mjs [python.exe]

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ScreenCapturer } from '../helper/capture.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })
const python = process.argv[2] || process.env.SSG_PYTHON || 'python'

const cap = new ScreenCapturer()
const frame = cap.capture()
const rawPath = path.join(out, 'frame.bgra')
fs.writeFileSync(rawPath, frame.bgra)
console.log('frame', frame.width + 'x' + frame.height, (frame.bgra.length / 1024 / 1024).toFixed(1) + 'MB')
cap.dispose()

const child = spawn(python, [path.join(root, 'helper', 'ocr-worker.py')], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''
const waiters = new Map()
let seq = 0
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    const w = waiters.get(msg.id)
    if (w) { waiters.delete(msg.id); w(msg) }
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (d) => process.stderr.write('[py] ' + d))
const call = (req) => new Promise((resolve, reject) => {
  const id = ++seq
  waiters.set(id, resolve)
  child.stdin.write(JSON.stringify({ id, ...req }) + '\n')
  setTimeout(() => { if (waiters.delete(id)) reject(new Error('timeout ' + req.cmd)) }, 30000)
})

const info = await call({ cmd: 'info' })
console.log('info', JSON.stringify(info))
for (let i = 0; i < 3; i++) {
  const r = await call({ cmd: 'ocr', path: rawPath, width: frame.width, height: frame.height })
  if (!r.ok) { console.log('ocr failed', r.error); break }
  console.log(`ocr#${i} ms=${r.ms} lines=${r.lines.length}`)
  if (i === 0) {
    for (const l of r.lines.slice(0, 14)) console.log('  ', JSON.stringify(l.text), `${l.x},${l.y} ${l.w}x${l.h}`)
  }
}
await call({ cmd: 'quit' })
child.kill()
process.exit(0)
