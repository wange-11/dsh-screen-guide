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
- anchor.text 必须来自截图上真实可见的文字，优先按钮、菜单、标签、复选框旁的字；不要编造，英文按截图原样大小写。
- 每一步只做一件事。点击步骤写清点哪个控件；输入步骤在 typeText 写要输入的内容，keys 写确认按键（如 ["Enter"]）；快捷键步骤把按键放进 keys（如 ["Ctrl", "Shift", "Esc"]）。
- hint 要教方法，不要只写"点击这里"；why 要解释原因。
- 不要输出与当前屏幕无关的步骤；如果任务在当前界面已经完成，steps 返回空数组。`

export function buildPlannerPrompt({ task, app, foreground }) {
  const lines = [`任务：${clean(task, 400)}`]
  if (app) lines.push(`用户指定的应用：${clean(app, 80)}`)
  if (foreground) {
    const title = clean(foreground.title, 120)
    const proc = clean(foreground.process, 80)
    if (title || proc) lines.push(`当前前台窗口：${proc || '未知程序'}${title ? ` — 「${title}」` : ''}`)
  }
  lines.push('请根据截图输出 JSON 步骤计划。')
  return lines.join('\n')
}

export const FALLBACK_SYSTEM = `你是屏幕定位助手。根据步骤描述和截图，找出用户现在应该操作的目标位置。
只输出一个 JSON 对象，不要 markdown 代码块：
{"found": true, "x": 0到1000的整数, "y": 0到1000的整数, "label": "你定位到的控件文字", "confidence": 0到1的小数}
找不到目标就输出 {"found": false, "reason": "简短原因"}。
x/y 是目标控件中心在整张截图中的相对位置：0 表示最左/最上，1000 表示最右/最下。`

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
  const rx = Number(src.x)
  const ry = Number(src.y)
  if (!found || !Number.isFinite(rx) || !Number.isFinite(ry)) return { found: false, reason: clean(src.reason, 120) }
  const x = Math.round(Math.max(0, Math.min(1000, rx)) / 1000 * frameWidth) + offsetX
  const y = Math.round(Math.max(0, Math.min(1000, ry)) / 1000 * frameHeight) + offsetY
  const conf = Number(src.confidence)
  return {
    found: true,
    x,
    y,
    label: clean(src.label, 60),
    confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.6,
  }
}
