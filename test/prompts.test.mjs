import test from 'node:test'
import assert from 'node:assert/strict'
import { parseJsonLoose, normalizePlan, normalizeFallback, buildPlannerPrompt, buildFallbackPrompt, buildVisionRefinePrompt, PLANNER_SYSTEM, FALLBACK_SYSTEM } from '../lib/prompts.js'

test('parseJsonLoose handles fences, prose and trailing commas', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 })
  assert.deepEqual(parseJsonLoose('```json\n{"a":[1,2,]}\n```'), { a: [1, 2] })
  assert.deepEqual(parseJsonLoose('好的，计划如下：\n{"steps":[]}\n希望有帮助'), { steps: [] })
  assert.equal(parseJsonLoose('not json at all'), null)
  assert.equal(parseJsonLoose(''), null)
})

test('parseJsonLoose recovers a truncated object', () => {
  const raw = '{"app":"安装程序","steps":[{"goal":"点下一步","hint":"点右下角下一步","action":"click","anchor":{"text":"下一步","near":""}},{"goal":"完成"'
  const parsed = parseJsonLoose(raw)
  assert.ok(parsed && Array.isArray(parsed.steps))
  assert.equal(parsed.steps.length, 1)
})

test('normalizePlan fills defaults and infers actions', () => {
  const plan = normalizePlan({
    app: 'Python Setup',
    done: '看到 Setup was successful',
    steps: [
      { goal: '勾选 PATH', hint: '点一下 Add python.exe to PATH', why: '方便命令行直接运行', action: 'click', anchor: { text: 'Add python.exe to PATH', near: 'Customize' } },
      { hint: '点 Install Now', anchor: 'Install Now' },
      { hint: '输入确认', typeText: 'yes' },
      { goal: '按回车继续', keys: ['Enter'] },
      { goal: '', hint: '' },
      'garbage',
    ],
  }, { maxSteps: 8 })
  assert.equal(plan.app, 'Python Setup')
  assert.equal(plan.steps.length, 5)
  assert.equal(plan.steps[0].action, 'click')
  assert.equal(plan.steps[0].anchor.text, 'Add python.exe to PATH')
  assert.equal(plan.steps[0].anchor.near, 'Customize')
  assert.equal(plan.steps[1].action, 'click')
  assert.equal(plan.steps[1].anchor.text, 'Install Now')
  assert.equal(plan.steps[2].action, 'type')
  assert.equal(plan.steps[2].typeText, 'yes')
  assert.equal(plan.steps[3].action, 'key')
  assert.deepEqual(plan.steps[3].keys, ['Enter'])
  assert.equal(plan.steps[4].goal, '继续下一步')
})

test('normalizePlan enforces maxSteps', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ goal: `g${i}`, hint: `h${i}`, anchor: { text: `b${i}` } }))
  const plan = normalizePlan({ steps: many }, { maxSteps: 3 })
  assert.equal(plan.steps.length, 3)
})

test('normalizeFallback converts 0..1000 coordinates to frame pixels with offset', () => {
  const r = normalizeFallback({ found: true, x: 500, y: 250, label: 'Install', confidence: 0.82 }, { frameWidth: 1280, frameHeight: 800, offsetX: 100, offsetY: 50 })
  assert.equal(r.found, true)
  assert.equal(r.x, 740)
  assert.equal(r.y, 250)
  assert.equal(r.label, 'Install')
  assert.equal(r.confidence, 0.82)
  const miss = normalizeFallback({ found: false, reason: 'not visible' }, { frameWidth: 1280, frameHeight: 800 })
  assert.equal(miss.found, false)
  assert.equal(miss.reason, 'not visible')
  const clamped = normalizeFallback({ found: true, x: 5000, y: -20 }, { frameWidth: 1000, frameHeight: 500 })
  assert.equal(clamped.x, 1000)
  assert.equal(clamped.y, 0)
})

test('normalizeFallback prefers the centre of a bounding box', () => {
  const opts = { frameWidth: 1000, frameHeight: 1000 }
  const boxed = normalizeFallback({ found: true, bbox: [400, 200, 600, 400], x: 100, y: 100 }, opts)
  assert.equal(boxed.x, 500)
  assert.equal(boxed.y, 300)
  assert.equal(boxed.boxed, true)
  assert.deepEqual(boxed.rect, { x: 400, y: 200, w: 200, h: 200 })
  const objectBox = normalizeFallback({ found: true, box: { left: 400, top: 200, right: 600, bottom: 400 } }, opts)
  assert.equal(objectBox.x, 500)
  assert.deepEqual(objectBox.rect, { x: 400, y: 200, w: 200, h: 200 })
  const offsetBox = normalizeFallback({ found: true, bbox: [400, 200, 600, 400] }, { frameWidth: 1000, frameHeight: 1000, offsetX: 100, offsetY: 50 })
  assert.deepEqual(offsetBox.rect, { x: 500, y: 250, w: 200, h: 200 })
  const clampedBox = normalizeFallback({ found: true, bbox: [-100, -100, 500, 500] }, opts)
  assert.deepEqual(clampedBox.rect, { x: 0, y: 0, w: 500, h: 500 })
  const malformed = normalizeFallback({ found: true, bbox: [500, 200, 400, 400], x: 250, y: 750 }, opts)
  assert.equal(malformed.x, 250)
  assert.equal(malformed.rect, null)
  const pointOnly = normalizeFallback({ found: true, x: 250, y: 750 }, opts)
  assert.equal(pointOnly.y, 750)
  assert.equal(pointOnly.boxed, false)
  assert.equal(pointOnly.rect, null)
})

test('the vision refine prompt explains the zoomed crop and the previous centre', () => {
  const p = buildVisionRefinePrompt({ step: { goal: '打开 Edge', hint: '点任务栏图标', action: 'click', anchor: { text: 'Microsoft Edge' }, fallback: '最底部蓝绿色旋涡' }, level: 1, zoom: 3, previous: { x: 499, y: 500 } })
  assert.ok(p.includes('局部画面'))
  assert.ok(p.includes('3 倍'))
  assert.ok(p.includes('x=499, y=500'))
  assert.ok(p.includes('必须给出紧贴目标控件本体的 bbox'))
  assert.ok(p.includes('Microsoft Edge'))
  assert.ok(p.includes('最底部蓝绿色旋涡'))
  const first = buildVisionRefinePrompt({ step: { goal: 'g', hint: 'h' }, zoom: 4, previous: null })
  assert.ok(first.includes('4 倍'))
  assert.ok(!first.includes('上一轮中心换算'))
})

test('prompts embed the task, foreground window and step fields', () => {
  const p = buildPlannerPrompt({ task: '安装 Python', app: 'Setup', foreground: { title: 'Python 3.12 Setup', process: 'python-3.12.exe' } })
  assert.ok(p.includes('安装 Python'))
  assert.ok(p.includes('python-3.12.exe'))
  assert.ok(p.includes('Python 3.12 Setup'))
  const withApps = buildPlannerPrompt({ task: '打开 WorkBuddy 领取每日 100 积分', installedApps: ['WorkBuddy', 'WorkBuddy AI'] })
  assert.ok(withApps.includes('WorkBuddy、WorkBuddy AI'))
  assert.ok(withApps.includes('WorkBuddy AI'))
  assert.ok(withApps.includes('不要换成 WorkBuddy AI'))
  assert.ok(PLANNER_SYSTEM.includes('标题栏'))
  assert.ok(PLANNER_SYSTEM.includes('开始菜单搜索'))
  assert.ok(FALLBACK_SYSTEM.includes('标题栏'))
  assert.ok(PLANNER_SYSTEM.includes('纯数字'))
  assert.ok(FALLBACK_SYSTEM.includes('电池百分比'))
  assert.ok(withApps.includes('不代表图标此刻出现在截图里'))
  const f = buildFallbackPrompt({ step: { goal: '点下一步', hint: '点右下角', action: 'click', anchor: { text: 'Next', near: 'Back' }, fallback: '右下角蓝色按钮' }, level: 2 })
  assert.ok(f.includes('Next'))
  assert.ok(f.includes('右下角蓝色按钮'))
  assert.ok(f.includes('第二次定位'))
})
