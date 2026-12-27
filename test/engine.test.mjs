import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { GuideEngine } from '../lib/engine.js'
import { normalizeConfig } from '../lib/config.js'
import jpeg from 'jpeg-js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
      case 'capture-frame': return { ok: true, path: `frame-${++st.frameSeq}.bgra`, width: 2560, height: 1600, x: 0, y: 0, ...(args.jpeg ? { jpeg: 'ZmFrZS1qcGVn', jpegWidth: 1280, jpegHeight: 800 } : {}) }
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
  constructor(plan, fallback = { found: false }) { this.plan = plan; this.fallback = fallback; this.calls = [] }
  async ask(opts) {
    this.calls.push(opts)
    if (opts.tag === 'plan') return { text: JSON.stringify(this.plan), ms: 40 }
    return { text: JSON.stringify(this.fallback), ms: 25 }
  }
}

let solidJpegCache = ''
function solidJpegBase64() {
  if (solidJpegCache) return solidJpegCache
  const width = 1280, height = 800
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) { data[i] = 32; data[i + 1] = 38; data[i + 2] = 44; data[i + 3] = 255 }
  solidJpegCache = Buffer.from(jpeg.encode({ data, width, height }, 60).data).toString('base64')
  return solidJpegCache
}

const PLAN2 = {
  app: 'Python Setup',
  done: '看到 Setup was successful 即完成',
  steps: [
    { goal: '勾选 PATH', hint: '点一下 Add python.exe to PATH', why: '勾上后命令行能直接运行 python', action: 'click', expect: '小方框里出现对勾', anchor: { text: 'Add python.exe to PATH', near: '' } },
    { goal: '开始安装', hint: '点右下角的 Install Now', why: '开始复制文件', action: 'click', keys: [], anchor: { text: 'Install Now', near: '' } },
  ],
}

function makeEngine({ helper, llm, config = {} }) {
  const cfg = normalizeConfig({
    watchIntervalMs: 60,
    settleMs: 0,
    retrySettleMs: 0,
    suppressMs: 0,
    escalateMs: 60000,
    escalate2Ms: 120000,
    changeThreshold: 0.006,
    advanceThreshold: 0.035,
    ...config,
  })
  if (config.escalateMs != null) cfg.escalateMs = config.escalateMs
  if (config.escalate2Ms != null) cfg.escalate2Ms = config.escalate2Ms
  const log = { event() {} }
  return new GuideEngine({ ctx: {}, config: cfg, log, helper, llm })
}

const SCREEN1 = [mkLine('Add python.exe to PATH', 700, 720, 300, 26), mkLine('Install Now', 1500, 1100, 160, 40), mkLine('Cancel', 1700, 1100, 100, 40)]
const SCREEN2 = [mkLine('Install Now', 1500, 1100, 160, 40), mkLine('Setup was successful', 900, 500, 320, 30)]

test('start plans once and grounds step 1 via OCR', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(PLAN2)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '安装 Python 并勾选 PATH' })
  assert.equal(r.ok, true)
  assert.equal(r.steps.length, 2)
  assert.equal(r.grounded, true)
  assert.equal(llm.calls.length, 1) // planner only, no fallback
  assert.equal(llm.calls[0].tag, 'plan')
  assert.ok(llm.calls[0].maxTokens >= 3000) // 8 steps + reasoning must not be cut off at max-tokens

  const ov = helper.lastOverlay()
  assert.equal(ov.x, 850)
  assert.equal(ov.y, 733)
  const cap = helper.lastCaption()
  assert.equal(cap.mode, 'hint')
  assert.equal(cap.step, 1)
  assert.equal(cap.total, 2)
  assert.equal(cap.title, '点一下 Add python.exe to PATH')
  assert.equal(cap.why, '勾上后命令行能直接运行 python')

  const st = engine.status()
  assert.equal(st.state, 'guiding')
  assert.equal(st.stepIndex, 0)
  assert.equal(st.latency.count, 1)
  assert.equal(st.latency.transitions[0].source, 'ocr')
  assert.ok(st.latency.transitions[0].ocrMs >= 80)
})

test('interface change auto-advances to the next step without calling the model', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(PLAN2)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08
  await sleep(260)
  helper.state.diff = 0

  const st = engine.status()
  assert.equal(st.stepIndex, 1)
  assert.equal(st.current.goal, '开始安装')
  assert.equal(helper.lastOverlay().x, 1580)
  assert.equal(helper.lastOverlay().y, 1120)
  assert.equal(llm.calls.length, 1) // still planner only: local match handled the transition
  assert.equal(st.latency.count, 2)
  assert.equal(st.latency.transitions[1].source, 'ocr')
  assert.ok(st.latency.transitions[1].totalMs >= 0)
})

test('small popup-sized change (.012) advances; idle noise does not trigger OCR', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const llm = new FakeLLM(PLAN2)
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  const ocrCalls = () => helper.calls.filter(([cmd]) => cmd === 'ocr').length
  const ocrBeforeNoise = ocrCalls()
  helper.state.diff = 0.0004 // measured idle noise of the 40×24 luminance fingerprint
  await sleep(180)
  assert.equal(engine.status().stepIndex, 0)
  assert.equal(ocrCalls(), ocrBeforeNoise)

  helper.state.lines = SCREEN2
  helper.state.diff = 0.012 // measured WorkBuddy account-menu change (~0.011–0.016)
  for (let i = 0; i < 60; i++) {
    if (engine.status().stepIndex === 1 && helper.lastOverlay()?.x === 1580) break
    await sleep(25)
  }
  helper.state.diff = 0
  assert.equal(engine.status().stepIndex, 1)
  assert.equal(engine.status().current.goal, '开始安装')
  assert.equal(helper.lastOverlay().x, 1580)
  assert.equal(llm.calls.length, 1) // the local OCR path still handles the transition
})

test('idle fast-path still probes for input-free screen changes', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  helper.state.idle = true
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2), config: { watchIntervalMs: 30, idleSkipMs: 2500, idleProbeMs: 180 } })
  t.after(() => engine.dispose())

  await engine.start({ task: '安装 Python' })
  await sleep(90) // several ticks take the idle-skip path
  helper.state.lines = SCREEN2
  helper.state.diff = 0.08 // e.g. another process opened the window
  for (let i = 0; i < 40 && engine.status().stepIndex === 0; i++) await sleep(25)

  assert.equal(engine.status().stepIndex, 1)
  assert.ok(helper.calls.some(([cmd, args]) => cmd === 'capture-diff' && args.idleSkipMs))
  assert.ok(helper.calls.some(([cmd, args]) => cmd === 'capture-diff' && !args.idleSkipMs && !args.reset))
})

test('vision fallback locates a step when OCR has no matching text', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const plan = { steps: [{ goal: '打开高级选项', hint: '点左下角 Advanced options', why: '', action: 'click', anchor: { text: 'Advanced options', near: '' }, fallback: '左下角蓝色链接' }] }
  const llm = new FakeLLM(plan, { found: true, x: 500, y: 500, label: 'Advanced options', confidence: 0.8 })
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())

  const r = await engine.start({ task: '打开高级选项' })
  assert.equal(r.ok, true)
  assert.equal(r.grounded, true)
  const fallbackCall = llm.calls.find((c) => c.tag === 'fallback')
  assert.ok(fallbackCall)
  assert.equal(llm.calls.filter((c) => c.tag === 'fallback').length, 1)
  assert.ok(fallbackCall.maxTokens >= 600) // reasoning models need room for internal thinking plus JSON
  const ov = helper.lastOverlay()
  assert.equal(ov.x, 1280) // 0.5 * 2560 physical frame width, not the 1280 preview width
  assert.equal(ov.y, 800) // 0.5 * 1600 physical frame height, not the 800 preview height
  assert.equal(engine.status().latency.transitions[0].source, 'vision')
  assert.equal(ov.radius, 44) // point-only anchors keep the configured base
  assert.equal(engine.status().current.cursorRadius, 44)
})

test('a boxed vision anchor is re-boxed on a 3x crop before it is shown', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('Welcome', 100, 100, 200, 30)]
  const plan = { steps: [{ goal: '打开 Edge', hint: '点任务栏中的 Edge', why: '', action: 'click', anchor: { text: 'Microsoft Edge', near: '' }, fallback: '屏幕最底部任务栏的蓝绿色旋涡图标' }] }
  const llm = new FakeLLM(plan)
  llm.ask = async (opts) => {
    llm.calls.push(opts)
    if (opts.tag === 'plan') return { text: JSON.stringify(plan), ms: 40 }
    if (opts.tag === 'fallback') return { text: JSON.stringify({ found: true, bbox: [300, 600, 340, 640], label: '任务栏图标', confidence: 0.8 }), ms: 25 }
    if (opts.tag === 'refine') return { text: JSON.stringify({ found: true, bbox: [549, 470, 618, 530], label: 'Microsoft Edge', confidence: 0.93 }), ms: 25 }
    throw new Error('unexpected model tag ' + opts.tag)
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
  assert.deepEqual(llm.calls.map((c) => c.tag), ['plan', 'fallback', 'refine'])
  const refine = llm.calls[2]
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

test('cursor radius follows the anchored target and the helper DPI scale', async (t) => {
  const helper = new FakeHelper()
  helper.state.scale = 1.5
  helper.state.lines = [
    mkLine('小按钮', 100, 100, 120, 48), // 80×32 logical pixels
    mkLine('大按钮', 500, 300, 300, 100), // 200×67 logical pixels, reaches the cap
  ]
  const plan = { steps: [
    { goal: '点小按钮', hint: '点一下小按钮', why: '', action: 'click', anchor: { text: '小按钮', near: '' } },
    { goal: '点大按钮', hint: '点一下大按钮', why: '', action: 'click', anchor: { text: '大按钮', near: '' } },
  ] }
  const engine = makeEngine({ helper, llm: new FakeLLM(plan), config: { ringRadius: 44 } })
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  await engine.control('next')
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

test('caption buttons and hotkey events work through helper events', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.emit('caption-click', { id: 'next' })
  await sleep(120)
  assert.equal(engine.status().stepIndex, 1)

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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2), config: { escalateMs: 80, escalate2Ms: 200 } })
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

test('a click on the highlighted target triggers verification and advances', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = SCREEN1
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
  t.after(() => engine.dispose())
  await engine.start({ task: '安装 Python' })

  helper.state.lines = SCREEN2 // the click "worked": screen now shows the next page
  helper.emit('click', { x: 850, y: 733 })
  await sleep(650)
  const st = engine.status()
  assert.equal(st.stepIndex, 1)
  assert.equal(st.current.goal, '开始安装')
  assert.equal(helper.lastOverlay().x, 1580)
})

test('a click that only focuses a type step does not verify-advance', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = [mkLine('地址栏', 600, 90, 220, 30), mkLine('新建标签页', 800, 300, 200, 40)]
  const plan = {
    app: 'Microsoft Edge',
    steps: [
      { goal: '输入 AutoCAD 官网地址', hint: '点一下地址栏输入网址', why: '先打开官网', action: 'type', keys: ['Enter'], typeText: 'https://www.autodesk.com.cn', anchor: { text: '地址栏', near: '' } },
      { goal: '打开产品菜单', hint: '点顶部产品', why: '', action: 'click', anchor: { text: '产品', near: '' } },
    ],
  }
  const llm = new FakeLLM(plan)
  const engine = makeEngine({ helper, llm, config: { autoAdvance: true } })
  t.after(() => engine.dispose())
  await engine.start({ task: '进入 AutoCAD 官网' })

  const anchor = engine.status().current.anchor
  assert.ok(anchor)
  assert.equal(engine.status().current.action, 'type')

  // The user clicked the address bar to focus it. The OCR label is gone and
  // the next step's label is not on screen: the old fallback wrongly advanced.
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2), config: { escalateMs: 90, escalate2Ms: 200 } })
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

test('start reports a readable error when the planner returns no steps', async (t) => {
  const helper = new FakeHelper()
  helper.state.lines = []
  const llm = new FakeLLM({ app: '桌面', done: '已经完成', steps: [] })
  const engine = makeEngine({ helper, llm })
  t.after(() => engine.dispose())
  const r = await engine.start({ task: '把窗口最大化' })
  assert.equal(r.ok, true)
  assert.equal(r.steps.length, 0)
  assert.equal(engine.status().state, 'finished')
  assert.equal(helper.lastCaption().title, '本次引导结束')
})

test('planner failure surfaces as a caption and an error result', async (t) => {
  const helper = new FakeHelper()
  const badLLM = { ask: async () => { throw new Error('llm timeout after 45000ms') } }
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2), config: { escalateMs: 120, escalate2Ms: 300 } })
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
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
  engine.dispose()
  assert.equal(calls, 0)
})

test('dispose awaits the final hide before a caller stops the helper', async () => {
  const helper = new FakeHelper()
  const originalCall = helper.call.bind(helper)
  helper.call = async (cmd, args) => { if (cmd === 'caption-hide') await sleep(25); return originalCall(cmd, args) }
  const engine = makeEngine({ helper, llm: new FakeLLM(PLAN2) })
  let finished = false
  const pending = engine.dispose().then(() => { finished = true })
  await sleep(5)
  assert.equal(finished, false)
  await pending
  assert.equal(finished, true)
  assert.ok(helper.calls.some((c) => c[0] === 'overlay-hide'))
  assert.ok(helper.calls.some((c) => c[0] === 'caption-hide'))
})
