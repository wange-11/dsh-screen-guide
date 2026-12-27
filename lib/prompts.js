// Prompts and tolerant parsing for the two vision-model calls:
//   1. planner  — turn a task + screenshot into a short step plan with anchors
//   2. fallback — locate one step on a screenshot when local OCR matching fails

function clean(v, max = 160) {
  if (typeof v !== 'string') return ''
  return v.replace(/\s+/g, ' ').trim().slice(0, max)
}

export const PLANNER_SYSTEM = `你是一位耐心的电脑操作教练，只负责"指路"，绝不代替用户操作。用户会给你一个任务和一张当前屏幕截图。
请把任务拆成 3 到 8 个最小的操作步骤，让用户看着你的提示能自己一步步完成。用户是新手，需要学会而不是照抄。

只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。格式：
{
  "app": "当前界面的应用或页面名称",
  "steps": [
    {
      "goal": "这一步要达成的结果（不超过 20 字）",
      "hint": "给用户的一句操作提示（不超过 40 字，口语化，直接说点哪里或输入什么）",
      "why": "为什么要做这一步（不超过 30 字，帮用户理解而不是死记）",
      "action": "click | type | key | scroll | wait | read",
      "keys": ["Ctrl", "S"],
      "typeText": "",
      "anchor": { "text": "屏幕上真实可见的按钮/菜单/标签文字原文", "near": "附近的参照文字，没有就留空" },
      "fallback": "找不到文字时用位置描述（如：窗口右下角的蓝色按钮）",
      "expect": "完成后画面会有什么变化"
    }
  ],
  "done": "全部完成后怎么确认任务成功"
}

规则：
- anchor.text 必须是截图里真实可见、可操作的控件文字（按钮、菜单项、标签、复选框旁的字）；绝不能拿标题栏、聊天气泡、说明文字或任务描述里出现的词当 anchor.text。不要编造，英文按截图原样大小写。
- 纯数字（如 96、100）或一两个字的短词会在状态栏等处重复出现，不要单独作为 anchor.text。如果余额或按钮只有数字可认，把 anchor.text 留空，并在 fallback 写清它在哪个窗口、哪个区域的哪个特征旁（例如「WorkBuddy 窗口左下角头像旁的点数」），让视觉定位模型直接看截图找。数字连在完整按钮文案里（如「领取 100 积分」）时可以照原文写全。
- 要打开某个应用但截图里没有清楚看到它的快捷方式/图标时，不要猜测桌面上有图标。先规划用开始菜单搜索：按 Win 键 → 输入完整应用名 → 在结果里选名称完全一致的那一项（不要选名字相近的另一个应用）。只有在截图里确实看见该控件时才直接点它；拿不准时 anchor.text 留空，用 fallback 描述。
- 名称相近的应用可能是两个不同的应用：按用户写出的完整名称选，不要擅自换成另一个版本（例如用户只写「WorkBuddy」时不要选「WorkBuddy AI」）。
- 每一步只做一件事。点击步骤写清点哪个控件；输入步骤在 typeText 写要输入的内容，keys 写确认按键（如 ["Enter"]）；快捷键步骤把按键放进 keys（如 ["Ctrl", "Shift", "Esc"]）。
- hint 要教方法，不要只写"点击这里"；why 要解释原因。
- 不要输出与当前屏幕无关的步骤；如果任务在当前界面已经完成，steps 返回空数组。`

export function buildPlannerPrompt({ task, app, foreground, installedApps = [] }) {
  const lines = [`任务：${clean(task, 400)}`]
  if (app) lines.push(`用户指定的应用：${clean(app, 80)}`)
  if (foreground) {
    const title = clean(foreground.title, 120)
    const proc = clean(foreground.process, 80)
    if (title || proc) lines.push(`当前前台窗口：${proc || '未知程序'}${title ? ` — 「${title}」` : ''}`)
  }
  const apps = Array.isArray(installedApps) ? installedApps.map((n) => clean(n, 60)).filter(Boolean).slice(0, 16) : []
  if (apps.length) {
    lines.push(`本机开始菜单/桌面的相关快捷方式：${apps.join('、')}`)
    lines.push('这些快捷方式里有名称相近但不同的应用。按用户指定的完整名称选：用户只写 WorkBuddy 就用 WorkBuddy，不要换成 WorkBuddy AI；用户说 WorkBuddy AI 才用后者。')
    lines.push('这些名字只是本机快捷方式的候选，不代表图标此刻出现在截图里。截图看不清图标时，不要直接点桌面，先规划用 Win 键打开开始菜单搜索它。')
  }
  lines.push('请根据截图输出 JSON 步骤计划。')
  return lines.join('\n')
}

export const FALLBACK_SYSTEM = `你是屏幕定位助手。根据步骤描述和截图，找出用户现在应该操作的目标位置。
只输出一个 JSON 对象，不要 markdown 代码块：
{"found": true, "bbox": [x1, y1, x2, y2], "x": 0到1000的整数, "y": 0到1000的整数, "label": "你定位到的控件文字", "confidence": 0到1的小数}
找不到目标就输出 {"found": false, "reason": "简短原因"}。
bbox 是目标控件本体的外接框（左、上、右、下，0 表示最左/最上，1000 表示最右/最下）；要框紧控件本身，不要框住周围整片区域或整行。
只找可操作的控件本体。标题栏、聊天内容、说明文字或任务描述里的同一个词不是目标，不要用它们的位置当答案。
提示里的文字只有数字时，不要顺手选电池百分比、时钟或其它同名数字；按步骤目标、位置描述和控件上下文找唯一可点击的那个。
x/y 必须是这个外接框的中心点（不是文字起点或箭头尖端）。如果无法给出外接框，可以省略 bbox，但仍给出目标控件中心的 x/y。`

export function buildFallbackPrompt({ step, level = 1 }) {
  const s = step || {}
  const lines = [
    `步骤目标：${clean(s.goal, 120)}`,
    `操作提示：${clean(s.hint, 160)}`,
    `动作类型：${clean(s.action, 20) || 'click'}`,
  ]
  if (s.anchor && s.anchor.text) lines.push(`目标控件上的文字：${clean(s.anchor.text, 80)}`)
  if (s.anchor && s.anchor.near) lines.push(`附近参照文字：${clean(s.anchor.near, 80)}`)
  if (s.fallback) lines.push(`位置描述：${clean(s.fallback, 120)}`)
  if (s.typeText) lines.push(`需要输入的内容：${clean(s.typeText, 80)}`)
  if (level >= 2) lines.push('这是第二次定位：请更仔细地在截图里寻找，优先找文字匹配的控件。')
  lines.push('请输出 JSON。')
  return lines.join('\n')
}

/** Prompt for the second, zoomed look. Previous coordinates are 0–1000 in this crop and are only a hint. */
export function buildVisionRefinePrompt({ step, level = 1, zoom = 3, previous = null }) {
  const lines = [buildFallbackPrompt({ step, level })]
  lines.push(`注意：这张图是围绕上一轮定位点裁切并放大的局部画面（约 ${zoom} 倍）。请重新核对真实控件的完整边缘。`)
  if (previous && Number.isFinite(Number(previous.x)) && Number.isFinite(Number(previous.y))) {
    lines.push(`上一轮中心换算到这张局部图约为 x=${Math.round(previous.x)}, y=${Math.round(previous.y)}（0–1000）。这只是搜索起点：如果控件旁边是另一个图标，请把 bbox 框紧正确的那个控件并重新给出它的中心。`)
  }
  lines.push('必须给出紧贴目标控件本体的 bbox；x/y 等于这个 bbox 的中心。')
  return lines.join('\n')
}

function balanceClosers(text) {
  const stack = []
  let inStr = false
  let esc = false
  for (const ch of text) {
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}' || ch === ']') stack.pop()
  }
  let closers = ''
  for (let i = stack.length - 1; i >= 0; i--) closers += stack[i] === '{' ? '}' : ']'
  return { inStr, closers }
}

function repairTruncated(body) {
  const min = Math.max(2, body.length - 900)
  for (let cut = body.length - 1; cut >= min; cut--) {
    let prefix = body.slice(0, cut + 1)
    // Drop dangling separators / incomplete key-value tails.
    prefix = prefix.replace(/[,\s]+$/, '')
    if (/[{[,:]$/.test(prefix)) continue
    const { inStr, closers } = balanceClosers(prefix)
    if (inStr) continue
    try {
      return JSON.parse(prefix + closers)
    } catch { /* keep shrinking */ }
  }
  return null
}

/** Extract the first JSON object from model output, tolerating fences/prose. */
export function parseJsonLoose(text) {
  if (text && typeof text === 'object') return text
  let s = String(text == null ? '' : text).trim()
  if (!s) return null
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0) return null
  const body = end > start ? s.slice(start, end + 1) : s.slice(start)
  try {
    return JSON.parse(body)
  } catch { /* try repairs */ }
  // Repair 1: strip trailing commas before } or ]
  const repaired = body.replace(/,\s*([}\]])/g, '$1')
  try {
    return JSON.parse(repaired)
  } catch { /* give up */ }
  // Repair 2: output was truncated — cut back to the last complete value and
  // close whatever brackets are still open.
  return repairTruncated(repaired)
}

const ACTIONS = new Set(['click', 'type', 'key', 'scroll', 'wait', 'read'])

/** Coerce a raw planner object into the step shape the engine relies on. */
export function normalizePlan(raw, { maxSteps = 8 } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const list = Array.isArray(src.steps) ? src.steps : []
  const steps = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const anchorRaw = item.anchor && typeof item.anchor === 'object' ? item.anchor : {}
    const anchorText = clean(anchorRaw.text || (typeof item.anchor === 'string' ? item.anchor : ''), 80)
    const near = clean(anchorRaw.near, 60)
    const typeText = clean(item.typeText, 120)
    const keys = Array.isArray(item.keys)
      ? item.keys.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim().slice(0, 32)).slice(0, 6)
      : []
    let action = ACTIONS.has(item.action) ? item.action : ''
    if (!action) action = typeText ? 'type' : keys.length && !anchorText ? 'key' : anchorText ? 'click' : 'read'
    const goal = clean(item.goal, 60) || clean(item.hint, 80) || '继续下一步'
    const hint = clean(item.hint, 100) || goal
    steps.push({
      goal,
      hint,
      why: clean(item.why, 80),
      action,
      keys,
      typeText,
      anchor: { text: anchorText, near },
      fallback: clean(item.fallback, 100),
      expect: clean(item.expect, 80),
    })
    if (steps.length >= maxSteps) break
  }
  return { app: clean(src.app, 60), done: clean(src.done, 120), steps }
}

/** Coerce a raw fallback object into { found, x, y, label, confidence }. */
export function normalizeFallback(raw, { frameWidth, frameHeight, offsetX = 0, offsetY = 0 } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const found = src.found === true
  // A bounding box is less ambiguous than a single predicted point: its centre
  // cancels edge/arrow-tip bias. Fall back to x/y when there is no usable box.
  function getBox(b) {
    let a = b
    if (typeof b === 'string') a = b.split(/[^0-9.+-]+/).filter(Boolean).map(Number)
    if (a && !Array.isArray(a) && typeof a === 'object') {
      a = [a.x1 ?? a.left, a.y1 ?? a.top, a.x2 ?? a.right, a.y2 ?? a.bottom]
    }
    if (!Array.isArray(a) || a.length !== 4) return null
    const [x1, y1, x2, y2] = a.map(Number)
    if (![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return null
    const clamp = (v) => Math.max(0, Math.min(1000, v))
    const box = [clamp(x1), clamp(y1), clamp(x2), clamp(y2)]
    return box[2] > box[0] && box[3] > box[1] ? box : null
  }
  const box = getBox(src.bbox ?? src.box)
  const rx = box ? (box[0] + box[2]) / 2 : Number(src.x)
  const ry = box ? (box[1] + box[3]) / 2 : Number(src.y)
  if (!found || !Number.isFinite(rx) || !Number.isFinite(ry)) return { found: false, reason: clean(src.reason, 120) }
  const x = Math.round(Math.max(0, Math.min(1000, rx)) / 1000 * frameWidth) + offsetX
  const y = Math.round(Math.max(0, Math.min(1000, ry)) / 1000 * frameHeight) + offsetY
  let rect = null
  if (box) {
    const bx1 = Math.round(box[0] / 1000 * frameWidth) + offsetX
    const by1 = Math.round(box[1] / 1000 * frameHeight) + offsetY
    const bx2 = Math.round(box[2] / 1000 * frameWidth) + offsetX
    const by2 = Math.round(box[3] / 1000 * frameHeight) + offsetY
    rect = { x: bx1, y: by1, w: Math.max(1, bx2 - bx1), h: Math.max(1, by2 - by1) }
  }
  const conf = Number(src.confidence)
  return {
    found: true,
    x,
    y,
    label: clean(src.label, 60),
    confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.6,
    boxed: !!box,
    rect,
  }
}

