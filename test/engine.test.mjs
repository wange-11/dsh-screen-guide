import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { GuideEngine } from '../lib/engine.js'
import { normalizeConfig } from '../lib/config.js'
import jpeg from 'jpeg-js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(predicate, ms = 1500) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (predicate()) return true
    await sleep(8)
  }
  return !!predicate()
}

const mkLine = (text, x, y, w = 200, h = 28) => ({ text, x, y, w, h, words: [{ text, x, y, w, h }] })

class FakeHelper extends EventEmitter {
  constructor() {
    super()
    this.calls = []
    this.state = {
      diff: 0,
      idle: false,
      lines: [],
      fg: { title: 'Python 3.12 Setup', process: 'python-3.12.exe', rect: { left: 0, top: 0, right: 2560, bottom: 1600 } },
      frameSeq: 0,
    }
  }

  async call(cmd, args = {}) {
    this.calls.push([cmd, args])
    const st = this.state
    switch (cmd) {
      case 'init': return { ok: true, version: '0.1.0', ...(st.scale ? { scale: st.scale } : {}) }
      case 'capture-frame': return { ok: true, path: 'frame-' + (++st.frameSeq) + '.bgra', width: 2560, height: 1600, x: 0, y: 0, ...(args.jpeg ? { jpeg: 'ZmFrZS1qcGVn', jpegWidth: 1280, jpegHeight: 800 } : {}) }
      case 'capture-diff': {
        if (args.idleSkipMs && !args.reset && st.idle) return { ok: true, changed: 0, idle: true, idleMs: args.idleSkipMs + 1, ms: 0 }
        return { ok: true, changed: st.diff, ms: 1 }
      }
      case 'ocr': return { ok: true, lines: st.lines, ms: 80, cropped: false }
      case 'foreground': return { ok: true, foreground: st.fg }
      case 'overlay-show': return { ok: true }
      case 'overlay-hide': return { ok: true }
      case 'caption-show': return { ok: true }
      case 'caption-hide': return { ok: true }
      default: return { ok: true }
    }
  }

  captions() { return this.calls.filter((c) => c[0] === 'caption-show').map((c) => c[1].state) }
  lastCaption() { const c = this.captions(); return c.length ? c[c.length - 1] : null }
  overlays() { return this.calls.filter((c) => c[0] === 'overlay-show').map((c) => c[1]) }
  lastOverlay() { const o = this.overlays(); return o.length ? o[o.length - 1] : null }
}

class FakeLLM {
  constructor(decisions, fallback = { found: false }, refine = { found: false }) {
    this.decisions = Array.isArray(decisions) ? decisions.slice() : [decisions]
    this.fallback = fallback
    this.refine = refine
    this.calls = []
    this.thinkIndex = 0
  }
  async ask(opts) {
    this.calls.push(opts)
    if (opts.tag === 'think') {
      const d = this.decisions[Math.min(this.thinkIndex++, this.decisions.length - 1)]
      if (typeof d === 'function') return { text: JSON.stringify(d(opts)), ms: 40 }
      return { text: JSON.stringify(d), ms: 40 }
    }
    if (opts.tag === 'fallback') return { text: JSON.stringify(this.fallback), ms: 25 }
    if (opts.tag === 'refine') return { text: JSON.stringify(this.refine), ms: 25 }
    throw new Error('unexpected model tag ' + opts.tag)
  }
}
const thinkCalls = (llm) => llm.calls.filter((c) => c.tag === 'think')

let solidJpegCache = ''
function solidJpegBase64() {
  if (solidJpegCache) return solidJpegCache
  const width = 1280, height = 800
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) { data[i] = 32; data[i + 1] = 38; data[i + 2] = 44; data[i + 3] = 255 }
  solidJpegCache = Buffer.from(jpeg.encode({ data, width, height }, 60).data).toString('base64')
  return solidJpegCache
}

const stepDecision = (step, app = 'Python Setup', message = '') => ({ status: 'step', app, message, step })

const D1 = stepDecision({
  goal: '勾选 PATH',
  hint: '点一下 Add python.exe to PATH',
  why: '勾上后命令行能直接运行 python',
  action: 'click',
  keys: [],
  typeText: '',
  anchor: { text: 'Add python.exe to PATH', near: '', bbox: null },
  fallback: '',
  expect: '小方框里出现对勾',
})
const D2 = stepDecision({
  goal: '开始安装',
  hint: '点右下角的 Install Now',
  why: '开始复制文件',
  action: 'click',
  keys: [],
  typeText: '',
  anchor: { text: 'Install Now', near: '', bbox: null },
  fallback: '',
  expect: '进入安装进度',
})
const DONE = { status: 'done', app: 'Python Setup', message: '看到 Setup was successful，已经完成' }
const DECISIONS = [D1, D2, DONE]

function makeEngine({ helper, llm, config = {} }) {
  const cfg = normalizeConfig({
    watchIntervalMs: 60,
    settleMs: 0,
    retrySettleMs: 0,
    suppressMs: 0,
    changeStableMs: 0,
    escalateMs: 60000,
    escalate2Ms: 120000,
    changeThreshold: 0.006,
    ...config,
  })
  if (config.escalateMs != null) cfg.escalateMs = config.escalateMs
  if (config.escalate2Ms != null) cfg.escalate2Ms = config.escalate2Ms
  const log = { event() {} }
  return new GuideEngine({ ctx: {}, config: cfg, log, helper, llm })
}

const SCREEN1 = [mkLine('Add python.exe to PATH', 700, 720, 300, 26), mkLine('Install Now', 1500, 1100, 160, 40), mkLine('Cancel', 1700, 1100, 100, 40)]
const SCREEN2 = [mkLine('Install Now', 1500, 1100, 160, 40), mkLine('Setup was successful', 900, 500, 320, 30)]

test('start makes one live decision and grounds step 1 via OCR', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '安装 Python 并勾选 PATH' })
  assert.equal(r.ok, true)
  assert.equal(r.steps.length, 1) // no upfront step list
  assert.equal(r.steps[0].goal, '勾选 PATH')
  assert.equal(r.grounded, true)
  assert.equal(r.thinkCount, 1)
  assert.equal(llm.calls.length, 1) // one live decision, no fallback
  assert.equal(llm.calls[0].tag, 'think')
  assert.equal(llm.calls[0].maxTokens, 1400)
  assert.ok(llm.calls[0].prompt.includes('这是第一条引导'))
  assert.ok(llm.calls[0].prompt.includes('安装 Python 并勾选 PATH'))

  const ov = helper.lastOverlay()
  assert.equal(ov.x, 850)
  assert.equal(ov.y, 733)
  const cap = helper.lastCaption()
  assert.equal(cap.mode, 'hint')
  assert.equal(cap.step, 1)
  assert.equal(cap.total, 0)
  assert.equal(cap.chip, '第 1 步')
  assert.equal(cap.title, '点一下 Add python.exe to PATH')
  assert.equal(cap.why, '勾上后命令行能直接运行 python')

  const st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(st.stepIndex, 0)
  assert.equal(st.totalSteps, null)
  assert.equal(st.stepsOffered, 1)
  assert.equal(st.thinkCount, 1)
  assert.equal(st.current.total, null)
  assert.equal(st.latency.count, 1)
  assert.equal(st.latency.transitions[0].source, 'ocr')
  assert.ok(st.latency.transitions[0].ocrMs >= 80)
})

test('a screen change makes a fresh decision with the history, not a precomputed next step', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08
  assert.equal(await waitFor(() => thinkCalls(llm).length >= 2), true)
  helper.state.diff = 0
  assert.equal(await waitFor(() => engine.status().stepIndex === 1), true)

  const st = engine.status()
  assert.equal(st.stepIndex, 1)
  assert.equal(st.current.goal, '开始安装')
  assert.equal(st.stepsOffered, 2)
  assert.equal(helper.lastOverlay().x, 1580)
  assert.equal(helper.lastOverlay().y, 1120)
  assert.equal(llm.calls.length, 2) // the second call was made after seeing the new screen
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think', 'think'])
  assert.ok(llm.calls[1].prompt.includes('屏幕刚刚发生了变化'))
  assert.ok(llm.calls[1].prompt.includes('勾选 PATH')) // previous suggestion is context only
  assert.ok(llm.calls[1].prompt.includes('点一下 Add python.exe to PATH'))
  assert.ok(!llm.calls[1].prompt.includes('开始安装：'))
  assert.equal(st.latency.count, 2)
  assert.equal(st.latency.transitions[1].source, 'ocr')
  assert.ok(st.latency.transitions[1].totalMs >= 0)
  assert.equal(st.latency.transitions[1].step, 2)
})

test('small popup-sized change (.012) also gets a fresh decision; idle noise does not trigger a model call', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  helper.state.diff = 0.0004 // measured idle noise of the 40x24 luminance fingerprint
  await sleep(180)
  assert.equal(engine.status().stepIndex, 0)
  assert.equal(llm.calls.length, 1)

  helper.state.lines = SCREEN2
  helper.state.diff = 0.012 // measured WorkBuddy account-menu change (~0.011-0.016)
  assert.equal(await waitFor(() => thinkCalls(llm).length >= 2), true)
  helper.state.diff = 0
  assert.equal(await waitFor(() => engine.status().stepIndex === 1), true)
  assert.equal(engine.status().current.goal, '开始安装')
  assert.equal(helper.lastOverlay().x, 1580)
  assert.equal(llm.calls.length, 2)
})

test('idle fast-path still probes for input-free screen changes', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  helper.state.idle = true
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm, config: { watchIntervalMs: 30, idleSkipMs: 2500, idleProbeMs: 180 } })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  await sleep(90) // several ticks take the idle-skip path
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08 // e.g. another process opened the window
  assert.equal(await waitFor(() => thinkCalls(llm).length >= 2), true)
  helper.state.diff = 0
  assert.equal(await waitFor(() => engine.status().stepIndex === 1), true)

  assert.ok(helper.calls.some(([cmd, args]) => cmd === 'capture-diff' && args.idleSkipMs))
  assert.ok(helper.calls.some(([cmd, args]) => cmd === 'capture-diff' && !args.idleSkipMs && !args.reset))
})

test('loading motion is decided only after the screen stays quiet', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm, config: { changeStableMs: 400 } })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08 // a page still loading/laying out
  await sleep(260)
  assert.equal(thinkCalls(llm).length, 1) // motion alone must not call the model
  helper.state.diff = 0 // layout settles
  assert.equal(await waitFor(() => thinkCalls(llm).length >= 2), true)
  assert.equal(await waitFor(() => engine.status().stepIndex === 1), true)
  await sleep(180)
  assert.equal(thinkCalls(llm).length, 2) // one quiet transition, not a loop
})

test('vision fallback locates the decision when OCR has no matching text', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const d = stepDecision({
    goal: '打开高级选项', hint: '点左下角 Advanced options', why: '', action: 'click', keys: [], typeText: '',
    anchor: { text: 'Advanced options', near: '', bbox: null }, fallback: '左下角蓝色链接', expect: '',
  })
  const llm = new FakeLLM(d, { found: true, x: 500, y: 500, label: 'Advanced options', confidence: 0.8 })
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '打开高级选项' })
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think', 'fallback'])
  const fallbackCall = llm.calls.find((c) => c.tag === 'fallback')
  assert.equal(llm.calls.filter((c) => c.tag === 'fallback').length, 1)
  assert.ok(fallbackCall.maxTokens >= 600) // reasoning models need room for internal thinking plus JSON
  const ov = helper.lastOverlay()
  assert.equal(ov.x, 1280) // 0.5 * 2560 physical frame width, not the 1280 preview width
  assert.equal(ov.y, 800) // 0.5 * 1600 physical frame height, not the 800 preview height
  assert.equal(engine.status().latency.transitions[0].source, 'vision')
  assert.equal(ov.radius, 44) // point-only anchors keep the configured base
  assert.equal(engine.status().current.cursorRadius, 44)
})

test('a boxed decision anchor is re-boxed on a 3x crop before it is shown', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const dBox = stepDecision({
    goal: '打开 Edge', hint: '点任务栏中的 Edge', why: '', action: 'click', keys: [], typeText: '',
    anchor: { text: 'Microsoft Edge', near: '', bbox: [300, 600, 340, 640], confidence: 0.84 },
    fallback: '屏幕最底部任务栏的蓝绿色旋涡图标', expect: '',
  }, 'Microsoft Edge')
  const llm = new FakeLLM(dBox)
  const baseAsk = llm.ask.bind(llm)
  llm.ask = async (opts) => {
    if (opts.tag === 'refine') {
      llm.calls.push(opts)
      return { text: JSON.stringify({ found: true, bbox: [549, 470, 618, 530], label: 'Microsoft Edge', confidence: 0.93 }), ms: 25 }
    }
    return baseAsk(opts)
  }
  const valid = solidJpegBase64()
  const originalCall = helper.call.bind(helper)
  helper.call = async (cmd, args = {}) => {
    const r = await originalCall(cmd, args)
    return cmd === 'capture-frame' && args.jpeg ? { ...r, jpeg: valid, jpegWidth: 1280, jpegHeight: 800 } : r
  }
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '打开 Edge' })
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think', 'refine']) // the decision box is already usable
  const refine = llm.calls[1]
  assert.ok(refine.prompt.includes('x=499, y=500')) // first-pass centre in the 360x240 crop
  assert.ok(refine.prompt.includes('3 倍'))
  const crop = jpeg.decode(Buffer.from(refine.jpegBase64, 'base64'), { useTArray: true })
  assert.equal(crop.width, 1080)
  assert.equal(crop.height, 720)

  const st = engine.status()
  assert.equal(st.current.anchor.x, 880)
  assert.equal(st.current.anchor.y, 992)
  assert.deepEqual(st.current.anchor.rect, { x: 856, y: 978, w: 48, h: 28 })
  assert.equal(st.current.anchor.text, 'Microsoft Edge')
  assert.equal(st.current.anchor.source, 'vision')
  assert.equal(helper.lastOverlay().x, 880)
  assert.equal(helper.lastOverlay().y, 992)
  assert.equal(engine._anchorHit(st.current.anchor, 880, 992), true)
  assert.equal(engine._anchorHit({ x: 819, y: 992, rect: null }, 880, 992), false)
  assert.equal(st.latency.transitions[0].source, 'vision')
  assert.equal(helper.lastOverlay().radius, 36)
  assert.equal(st.current.cursorRadius, 36)
})

test('a decision box filters OCR hits and a failed refine falls through to the full-frame fallback', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [
    mkLine('Microsoft Edge', 100, 1200, 200, 30),
    mkLine('Welcome', 100, 100, 200, 30),
  ]
  const wide = stepDecision({
    goal: '在地址栏输入官网', hint: '在窗口顶部的地址栏输入官网地址', why: '', action: 'type', keys: ['Enter'], typeText: 'https://www.autodesk.com.cn',
    anchor: { text: 'Microsoft Edge', near: '', bbox: [50, 10, 950, 40] },
    fallback: '窗口顶部的地址栏', expect: '',
  }, 'Microsoft Edge')
  const llm = new FakeLLM(wide, { found: true, x: 500, y: 500, label: 'Microsoft Edge', confidence: 0.8 })
  const valid = solidJpegBase64()
  const originalCall = helper.call.bind(helper)
  helper.call = async (cmd, args = {}) => {
    const r = await originalCall(cmd, args)
    return cmd === 'capture-frame' && args.jpeg ? { ...r, jpeg: valid, jpegWidth: 1280, jpegHeight: 800 } : r
  }
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '打开 Edge' })
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  // OCR had an exact label far outside the predicted box: it must be ignored.
  // The 2304px-wide box gets a 960x240 crop at 2x (1920x480); its refine is
  // not found, so the bad box is discarded and the full-frame fallback runs.
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think', 'refine', 'fallback'])
  const refine = llm.calls[1]
  assert.ok(refine.prompt.includes('2 倍'))
  const crop = jpeg.decode(Buffer.from(refine.jpegBase64, 'base64'), { useTArray: true })
  assert.equal(crop.width, 1920)
  assert.equal(crop.height, 480)
  const st = engine.status()
  assert.equal(st.current.anchor.x, 1280)
  assert.equal(st.current.anchor.y, 800)
  assert.equal(st.current.anchor.source, 'vision')
  assert.equal(helper.lastOverlay().x, 1280)
  assert.equal(st.latency.transitions[0].source, 'vision')
})

test('a high-confidence decision box is used directly and skips the zoomed refine call', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const d = stepDecision({
    goal: '打开 Edge', hint: '点任务栏中的 Edge', why: '', action: 'click', keys: [], typeText: '',
    anchor: { text: 'Microsoft Edge', near: '', bbox: [300, 600, 340, 640], confidence: 0.92 },
    fallback: '屏幕最底部任务栏的蓝绿色旋涡图标', expect: '',
  }, 'Microsoft Edge')
  const llm = new FakeLLM(d)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '打开 Edge' })
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think']) // no refine round-trip
  const st = engine.status()
  assert.equal(st.current.anchor.x, 819)
  assert.equal(st.current.anchor.y, 992)
  assert.deepEqual(st.current.anchor.rect, { x: 768, y: 960, w: 102, h: 64 })
  assert.equal(st.current.anchor.source, 'vision')
  assert.equal(st.current.anchor.score, 0.92)
  assert.deepEqual(st.current.anchor.text, 'Microsoft Edge')
  assert.equal(helper.lastOverlay().x, 819)
  assert.equal(helper.lastOverlay().y, 992)
  assert.equal(st.latency.transitions[0].source, 'vision')
  assert.equal(st.locating, false)
})

test('the decided hint is captioned immediately while the anchor refine is still in flight', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const d = stepDecision({
    goal: '打开 Edge', hint: '点任务栏中的 Edge', why: '', action: 'click', keys: [], typeText: '',
    anchor: { text: 'Microsoft Edge', near: '', bbox: [300, 600, 340, 640], confidence: 0.5 },
    fallback: '屏幕最底部任务栏的蓝绿色旋涡图标', expect: '',
  }, 'Microsoft Edge')
  const valid = solidJpegBase64()
  const originalCall = helper.call.bind(helper)
  helper.call = async (cmd, args = {}) => {
    const r = await originalCall(cmd, args)
    return cmd === 'capture-frame' && args.jpeg ? { ...r, jpeg: valid, jpegWidth: 1280, jpegHeight: 800 } : r
  }
  const llm = new FakeLLM(d)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  llm.ask = async (opts) => {
    if (opts.tag === 'think') { llm.calls.push(opts); return { text: JSON.stringify(d), ms: 40 } }
    if (opts.tag === 'refine') {
      llm.calls.push(opts)
      await gate
      return { text: JSON.stringify({ found: true, bbox: [60, 50, 80, 70], label: 'Microsoft Edge', confidence: 0.93 }), ms: 25 }
    }
    throw new Error('unexpected model tag ' + opts.tag)
  }
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const starting = engine.start({ task: '打开 Edge' })
  assert.equal(await waitFor(() => helper.lastCaption() && helper.lastCaption().chip.endsWith('找位置中')), true)
  const early = helper.lastCaption()
  assert.equal(early.mode, 'hint')
  assert.equal(early.title, d.step.hint)
  assert.deepEqual(early.buttons, [])
  assert.equal(engine.status().locating, true)
  assert.equal(engine.status().current.anchor, null)
  assert.equal(helper.overlays().length, 0)
  assert.deepEqual(llm.calls.map((c) => c.tag), ['think', 'refine'])
  let settled = false
  starting.then(() => { settled = true })
  await sleep(25)
  assert.equal(settled, false)

  release()
  const r = await starting
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  assert.equal(engine.status().locating, false)
  assert.equal(helper.lastCaption().chip, '第 1 步')
  assert.equal(helper.lastCaption().title, d.step.hint)
  assert.equal(helper.lastCaption().buttons.length, 3)
  assert.equal(helper.lastOverlay().x, 510)
  assert.equal(helper.lastOverlay().y, 780)
  assert.ok(engine.status().latency.transitions[0].hintMs <= engine.status().latency.transitions[0].totalMs)
})

test('cursor radius follows the anchored target and the helper DPI scale', async (t) => {
  const helper = new FakeHelper()
  helper.state.scale = 1.5
  helper.state.lines = [
    mkLine('小按钮', 100, 100, 120, 48), // 80x32 logical pixels
    mkLine('大按钮', 500, 300, 300, 100), // 200x67 logical pixels, reaches the cap
  ]
  const small = stepDecision({ goal: '点小按钮', hint: '点一下小按钮', why: '', action: 'click', keys: [], typeText: '', anchor: { text: '小按钮', near: '', bbox: null }, fallback: '', expect: '' })
  const big = stepDecision({ goal: '点大按钮', hint: '点一下大按钮', why: '', action: 'click', keys: [], typeText: '', anchor: { text: '大按钮', near: '', bbox: null }, fallback: '', expect: '' })
  const engine = makeEngine({ helper, llm: new FakeLLM([small, big]), config: { ringRadius: 44 } })
  t.after(() => engine.dispose())
  const r = await engine.start({ task: '按目标大小显示光标' })
  assert.equal(r.grounded, true)
  assert.equal(helper.lastOverlay().radius, 51)
  assert.equal(engine.status().current.cursorRadius, 51)

  await engine.control('next')
  assert.equal(engine.status().stepIndex, 1)
  assert.equal(helper.lastOverlay().radius, 96)
  assert.equal(engine.status().current.cursorRadius, 96)
})

test('control next / pause / resume / stop drive the overlay and caption', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  const nextResult = await engine.control('next')
  assert.equal(nextResult.ok, true)
  assert.equal(engine.status().stepIndex, 1)
  assert.equal(helper.lastOverlay().x, 1580)

  await engine.control('pause')
  assert.equal(engine.status().paused, true)
  assert.equal(helper.lastCaption().mode, 'paused')

  await engine.control('resume')
  assert.equal(engine.status().paused, false)
  assert.equal(helper.lastCaption().mode, 'hint')

  await engine.control('stop')
  assert.equal(engine.status().state, 'finished')
  assert.equal(helper.lastCaption().mode, 'done')
  assert.equal(helper.lastCaption().title, '引导已停止')
  assert.equal(engine.status().summary.kind, 'stopped')
})

test('control retry asks for one fresh suggestion and replaces the current one', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const alt = stepDecision({
    goal: '重新勾选 PATH', hint: '点左边的 Add python.exe to PATH', why: '试试更准确的位置', action: 'click',
    keys: [], typeText: '', anchor: { text: 'Add python.exe to PATH', near: '', bbox: null }, fallback: '', expect: '出现对勾',
  })
  const llm = new FakeLLM([D1, alt])
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  const r = await engine.control('retry')
  assert.equal(r.ok, true)
  const st = engine.status()
  assert.equal(st.stepIndex, 0)
  assert.equal(st.stepsOffered, 1) // replaced, not appended
  assert.equal(st.current.goal, '重新勾选 PATH')
  assert.equal(st.thinkCount, 2)
  assert.ok(llm.calls[1].prompt.includes('用户点了「重来」'))
  assert.ok(llm.calls[1].prompt.includes('勾选 PATH'))
})

test('caption buttons and hotkey events work through helper events', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.emit('caption-click', { id: 'next' })
  assert.equal(await waitFor(() => engine.status().stepIndex === 1), true)
  assert.equal(engine.status().current.goal, '开始安装')

  helper.emit('hotkey', { action: 'pause' })
  await sleep(60)
  assert.equal(engine.status().paused, true)

  helper.emit('hotkey', { action: 'pause' })
  await sleep(60)
  assert.equal(engine.status().paused, false)
})

test('caption stop needs a confirming click and stay restores the step', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS), config: { escalateMs: 80, escalate2Ms: 200 } })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })
  const hintTitle = helper.lastCaption().title

  helper.emit('caption-click', { id: 'stop' })
  await sleep(60)
  let st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(st.stepIndex, 0)
  assert.equal(helper.lastCaption().title, '要停止本次引导吗？')
  assert.deepEqual(helper.lastCaption().buttons.map((b) => b.id), ['stay', 'stop'])
  assert.equal(helper.lastCaption().buttons[0].label, '继续引导')
  assert.equal(helper.lastCaption().buttons[1].label, '确认停止')

  // While the question is open: stray screen clicks are ignored and hints do not escalate.
  const wrongBefore = st.wrongClicks
  helper.emit('click', { x: 200, y: 200 })
  await sleep(120)
  st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(st.wrongClicks, wrongBefore)
  assert.equal(st.hintLevel, 1)
  assert.equal(helper.lastCaption().title, '要停止本次引导吗？')

  helper.emit('caption-click', { id: 'stay' })
  await sleep(60)
  st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(helper.lastCaption().mode, 'hint')
  assert.equal(helper.lastCaption().title, hintTitle)
  for (let i = 0; i < 30 && engine.status().hintLevel === 1; i++) await sleep(20)
  assert.equal(engine.status().hintLevel, 2) // the hint schedule resumes after stay

  helper.emit('caption-click', { id: 'stop' })
  await sleep(60)
  assert.equal(engine.status().state, 'guiding')
  assert.equal(helper.lastCaption().title, '要停止本次引导吗？')
  helper.emit('caption-click', { id: 'stop' })
  await sleep(60)
  assert.equal(engine.status().state, 'finished')
  assert.equal(engine.status().summary.kind, 'stopped')
  assert.equal(helper.lastCaption().title, '引导已停止')
})

test('a click on the highlighted target triggers a fresh click-context decision', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(DECISIONS)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.state.lines = SCREEN2 // the click "worked": screen now shows the next page
  helper.emit('click', { x: 850, y: 733 })
  assert.equal(await waitFor(() => engine.status().stepIndex === 1, 2000), true)
  const st = engine.status()
  assert.equal(st.current.goal, '开始安装')
  assert.equal(helper.lastOverlay().x, 1580)
  assert.equal(llm.calls.length, 2)
  assert.ok(llm.calls[1].prompt.includes('用户刚点了你上一轮圈出的目标'))
  assert.ok(llm.calls[1].prompt.includes('勾选 PATH'))
})

test('a click that only focuses a type step does not verify-advance', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('地址栏', 600, 90, 220, 30), mkLine('新建标签页', 800, 300, 200, 40)]
  const dType = stepDecision({
    goal: '输入 AutoCAD 官网地址', hint: '点一下地址栏输入网址', why: '先打开官网', action: 'type', keys: ['Enter'],
    typeText: 'https://www.autodesk.com.cn', anchor: { text: '地址栏', near: '', bbox: null }, fallback: '', expect: '',
  }, 'Microsoft Edge')
  const dNext = stepDecision({
    goal: '打开产品菜单', hint: '点顶部产品', why: '', action: 'click', keys: [], typeText: '',
    anchor: { text: '产品', near: '', bbox: null }, fallback: '', expect: '',
  }, 'Microsoft Edge')
  const llm = new FakeLLM([dType, dNext])
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  await engine.start({ task: '进入 AutoCAD 官网' })

  const anchor = engine.status().current.anchor
  assert.ok(anchor)
  assert.equal(engine.status().current.action, 'type')

  // The user clicked the address bar to focus it. A focus click must not be
  // treated as completing a type step; only a fresh screen check can move on.
  helper.state.lines = [mkLine('新建标签页', 800, 300, 200, 40)]
  const frameCalls = () => helper.calls.filter(([cmd]) => cmd === 'capture-frame').length
  const framesBefore = frameCalls()
  helper.emit('click', { x: anchor.x, y: anchor.y })
  await sleep(600)

  const st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(st.stepIndex, 0)
  assert.equal(st.current.action, 'type')
  assert.equal(st.hintLevel, 1)
  assert.equal(st.wrongClicks, 0)
  assert.equal(llm.calls.length, 1)
  assert.equal(frameCalls(), framesBefore)
})

test('a wrong click gets a gentle correction and keeps the step', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.emit('click', { x: 200, y: 200 })
  await sleep(80)
  const st = engine.status()
  assert.equal(st.stepIndex, 0)
  assert.equal(st.wrongClicks, 1)
  assert.ok(helper.lastCaption().why.includes('不是目标位置'))
  assert.ok(helper.overlays().length >= 2)
})

test('sensitive foreground window pauses and resumes automatically', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.state.fg = { title: '请输入支付密码', process: 'bank.exe', rect: { left: 0, top: 0, right: 800, bottom: 600 } }
  engine._lastSensitiveCheck = 0
  await sleep(200)
  let st = engine.status()
  assert.equal(st.paused, true)
  assert.equal(st.pauseReason, 'sensitive')
  assert.ok(helper.lastCaption().title.includes('敏感界面'))

  helper.state.fg = { title: 'Python 3.12 Setup', process: 'python-3.12.exe', rect: { left: 0, top: 0, right: 2560, bottom: 1600 } }
  engine._lastSensitiveCheck = 0
  await sleep(300)
  st = engine.status()
  assert.equal(st.paused, false)
})

test('stalling escalates hints in three levels', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS), config: { escalateMs: 90, escalate2Ms: 200 } })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })
  assert.equal(engine.status().hintLevel, 1)

  await sleep(140)
  assert.equal(engine.status().hintLevel, 2)
  assert.equal(helper.lastCaption().why, '完成后：小方框里出现对勾')

  await sleep(140)
  assert.equal(engine.status().hintLevel, 3)
  assert.ok(helper.lastCaption().title.startsWith('目标：'))
})

test('start reports a readable ending when the first screenshot is already done', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = []
  const llm = new FakeLLM([{ status: 'done', app: '桌面', message: '当前窗口已经是最大化了' }])
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  const r = await engine.start({ task: '把窗口最大化' })
  assert.equal(r.ok, true)
  assert.equal(r.steps.length, 0)
  assert.equal(r.message, '当前窗口已经是最大化了')
  assert.equal(engine.status().state, 'finished')
  assert.equal(engine.status().summary.kind, 'empty')
  assert.equal(helper.lastCaption().title, '本次引导结束')
})

test('a blocked decision ends with a readable reason instead of inventing steps', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = []
  const llm = new FakeLLM([{ status: 'blocked', app: '浏览器', message: '请先登录 Autodesk 账号' }])
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  const r = await engine.start({ task: '下载 CAD' })
  assert.equal(r.ok, true)
  assert.equal(r.steps.length, 0)
  assert.equal(engine.status().state, 'finished')
  assert.equal(engine.status().summary.kind, 'blocked')
  assert.equal(engine.status().summary.message, '请先登录 Autodesk 账号')
  assert.equal(helper.lastCaption().why, '请先登录 Autodesk 账号')
})

test('a screen change can end the guide when the model reports done', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM([D1, DONE])
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08
  assert.equal(await waitFor(() => thinkCalls(llm).length >= 2), true)
  helper.state.diff = 0
  assert.equal(await waitFor(() => engine.status().state === 'finished'), true)
  assert.equal(engine.status().summary.kind, 'done')
  assert.equal(helper.lastCaption().title, '完成！这一步你已经学会了')
  assert.equal(llm.calls.length, 2)
})

test('start think failure surfaces as a caption and an error result', async (t) => {
  const helper = new FakeHelper()
  const badLLM = { calls: [], ask: async () => { throw new Error('llm timeout after 45000ms') } }
  const engine = makeEngine({ helper, llm: badLLM })
  t.after(() => engine.dispose())
  const r = await engine.start({ task: '安装 Python' })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('llm timeout'))
  assert.equal(engine.status().state, 'error')
  assert.equal(helper.lastCaption().mode, 'done')
})

test('a step change cancels old escalation timers while the new step is grounding', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS), config: { escalateMs: 120, escalate2Ms: 300 } })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })
  await sleep(150)
  assert.equal(engine.status().hintLevel, 2)

  const originalGround = engine._groundCurrent.bind(engine)
  engine._groundCurrent = async (...args) => { await sleep(250); return originalGround(...args) }
  await engine.control('next')
  const st = engine.status()
  assert.equal(st.stepIndex, 1)
  assert.equal(st.hintLevel, 1)

  // The freshly scheduled escalation for the new step still works afterwards.
  await sleep(150)
  assert.equal(engine.status().hintLevel, 2)
})

test('dispose of an idle engine does not wake a cold helper', () => {
  const helper = new FakeHelper()
  helper.alive = false
  let calls = 0
  const originalCall = helper.call.bind(helper)
  helper.call = (...args) => { calls += 1; return originalCall(...args) }
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  engine.dispose()
  assert.equal(calls, 0)
})

test('dispose awaits the final hide before a caller stops the helper', async () => {
  const helper = new FakeHelper()
  const originalCall = helper.call.bind(helper)
  helper.call = async (cmd, args) => { if (cmd === 'caption-hide') await sleep(25); return originalCall(cmd, args) }
  const engine = makeEngine({ helper, llm: new FakeLLM(DECISIONS) })
  let finished = false
  const pending = engine.dispose().then(() => { finished = true })
  await sleep(5)
  assert.equal(finished, false)
  await pending
  assert.equal(finished, true)
  assert.ok(helper.calls.some((c) => c[0] === 'overlay-hide'))
  assert.ok(helper.calls.some((c) => c[0] === 'caption-hide'))
})
