// Real-screen dry run: real native helper + real Windows OCR + real overlay,
// with a canned plan standing in for the vision model (no network / API key
// needed). Drives start → screenshot → next → retry → pause → resume → stop
// and saves out/demo-*.jpg so the result can be inspected.
//   node scripts/dev-demo.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HelperClient } from '../lib/helper-client.js'
import { GuideEngine } from '../lib/engine.js'
import { normalizeConfig } from '../lib/config.js'
import { HELPER_PATH } from '../lib/paths.js'
import { createToolDefinitions } from '../lib/tools.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const events = []
const log = { event: (ev, data = {}) => { events.push({ ev, ...data }); if (process.env.SSG_VERBOSE) console.log('  [log]', ev, JSON.stringify(data)) } }

// The canned one-step decisions are built from live OCR text on this machine, so the demo always
// anchors to labels that really exist on the current screen.
const { findAnchor, normalizeText } = await import('../lib/text.js')

function buildAnchorsFromOcr(lines) {
  const picked = []
  const seen = new Set()
  for (const l of lines) {
    const raw = String(l.text || '').trim()
    if (l.w < 24 || l.h < 10) continue
    // Prefer the longest clean word inside the line ("Office" from "WPS Office"),
    // because single words survive OCR truncation better than whole labels.
    const tokens = raw.split(/\s+/).filter((t) => /^[\p{L}\p{N}]+$/u.test(t) && normalizeText(t).length >= 4)
    tokens.sort((a, b) => b.length - a.length)
    let anchor = tokens[0] || ''
    if (!anchor) {
      const norm = normalizeText(raw)
      // CJK labels come back space-separated; keep the whole label if it is clean.
      if (/^[\p{Script=Han}]+$/u.test(raw.replace(/\s+/g, '')) && norm.length >= 3 && norm.length <= 8) anchor = raw
    }
    if (!anchor) continue
    const norm = normalizeText(anchor)
    if (seen.has(norm)) continue
    const m = findAnchor({ text: anchor }, lines, { threshold: 0.85 })
    if (!m || m.score < 0.85) continue
    seen.add(norm)
    picked.push({ text: anchor, x: m.x, y: m.y })
  }
  // Spread the picks across the screen so the ring visibly moves.
  picked.sort((a, b) => a.y - b.y || a.x - b.x)
  const chosen = []
  if (picked.length <= 3) chosen.push(...picked)
  else {
    const step = (picked.length - 1) / 2
    for (let i = 0; i < 3; i++) chosen.push(picked[Math.round(i * step)])
  }
  return chosen
}

// A canned one-step decision source: each think call sees how many suggestions
// have already been shown and answers with exactly one step, never a plan.
let nextAnchor = 0
let lastAnchor = null
const llm = {
  async ask(opts) {
    if (opts.tag !== 'think') return { text: JSON.stringify({ found: false }), ms: 5 }
    const retry = String(opts.prompt || '').includes('用户点了「重来」')
    const a = retry ? lastAnchor : anchors[nextAnchor]
    if (!a) return { text: JSON.stringify({ status: 'done', app: '当前桌面', message: '演示结束：三个目标都看过了' }), ms: 5 }
    if (!retry) nextAnchor += 1
    lastAnchor = a
    return { text: JSON.stringify({
      status: 'step', app: '当前桌面',
      step: {
        goal: '找到「' + a.text.slice(0, 12) + '」',
        hint: '找到并点击「' + a.text.slice(0, 16) + '」',
        why: '这是演示选出的一个可见目标',
        action: 'click', expect: '界面进入对应内容',
        anchor: { text: a.text, near: '' },
        fallback: '屏幕坐标约 (' + a.x + ', ' + a.y + ') 的位置',
      },
    }), ms: 5 }
  },
}

const config = normalizeConfig({ watchIntervalMs: 140, settleMs: 120, suppressMs: 260, escalateMs: 20000, escalate2Ms: 40000 })
const helper = new HelperClient({ helperPath: HELPER_PATH, log })

// 0) read the screen once to pick real anchors for the canned one-step decisions
const boot = await helper.call('init', { config: { dataDir: process.env.SSG_DATA_DIR || undefined, pauseHotkey: config.pauseHotkey, accent: config.accent, ringRadius: config.ringRadius } }, 20000)
const f0 = await helper.call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 72 }, 15000)
const o0 = await helper.call('ocr', { path: f0.path, width: f0.width, height: f0.height }, 20000)
if (!o0.ok) throw new Error('OCR unavailable: ' + o0.error)
// Verify anchors on a second OCR pass: desktop-icon labels are tiny and OCR
// output fluctuates, so only keep labels that match twice in a row.
const f1 = await helper.call('capture-frame', {}, 15000)
const o1 = await helper.call('ocr', { path: f1.path, width: f1.width, height: f1.height }, 20000)
const first = buildAnchorsFromOcr(o0.lines || [])
const second = buildAnchorsFromOcr(o1.lines || [])
const secondNorms = new Set(second.map((a) => normalizeText(a.text)))
const anchors = first.filter((a) => secondNorms.has(normalizeText(a.text)))
if (anchors.length < 2) throw new Error('not enough stable OCR anchors on screen: ' + anchors.length)
console.log('demo anchors:', anchors.map((a) => `${a.text}@${a.x},${a.y}`).join(' | '), '| boot OCR', o0.ms + 'ms')

const engine = new GuideEngine({ ctx: {}, config, log, helper, llm })

async function shot(name) {
  const f = await helper.call('capture-frame', { jpeg: true, maxWidth: 1280, quality: 84 })
  fs.writeFileSync(path.join(out, name), Buffer.from(f.jpeg, 'base64'))
  console.log('saved', name)
}

try {
  console.log('--- start ---')
  const r = await engine.start({ task: '演示：跟着圆圈找到桌面上的三个图标' })
  console.log('start:', JSON.stringify({ ok: r.ok, grounded: r.grounded, steps: r.steps && r.steps.length, thinkMs: r.thinkMs, thinkCount: r.thinkCount, latency: r.latency, error: r.error }))
  if (!r.ok) throw new Error(r.error)
  await sleep(250)
  await shot('demo-step1.jpg')

  console.log('--- next ---')
  await engine.control('next')
  await sleep(250)
  console.log('step now:', JSON.stringify(engine.status().current))
  await shot('demo-step2.jpg')

  console.log('--- retry ---')
  await engine.control('retry')
  await sleep(200)

  console.log('--- pause / resume ---')
  await engine.control('pause')
  await sleep(150)
  await shot('demo-paused.jpg')
  await engine.control('resume')
  await sleep(150)

  console.log('--- status ---')
  const st = engine.status()
  console.log(JSON.stringify({ state: st.state, stepIndex: st.stepIndex, stepsOffered: st.stepsOffered, thinkCount: st.thinkCount, latency: { count: st.latency.count, p50Ms: st.latency.p50Ms, p90Ms: st.latency.p90Ms, transitions: st.latency.transitions } }, null, 1))

  console.log('--- tool output sample ---')
  const tools = createToolDefinitions({ engine, config, log, checkOcr: async () => ({ ok: true }), installOcr: async () => ({ ok: true }) })
  const statusText = tools[1].output.render({}, engine.status())[0].text
  console.log(statusText.slice(0, 300) + '…')

  console.log('--- stop ---')
  await engine.control('stop')
  await sleep(250)
  await shot('demo-done.jpg')
  console.log('final state:', engine.status().state, 'summary:', JSON.stringify(engine.status().summary && { kind: engine.status().summary.kind, completed: engine.status().summary.completed }))
  console.log('events:', events.map((e) => e.ev).join(', '))
} catch (err) {
  console.error('DEMO FAILED:', err)
} finally {
  engine.dispose()
  helper.stop()
  await sleep(400)
}
process.exit(0)