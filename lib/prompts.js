// Prompts and tolerant parsing for the live vision-model calls:
//   1. decision — look at the current screen and choose ONE next step (no upfront plan)
//   2. fallback/refine — locate that step's anchor when OCR misses or re-box it on a crop

function clean(v, max = 160) {
  if (typeof v !== 'string') return ''
  return v.replace(/\s+/g, ' ').trim().slice(0, max)
}

export const DECISION_SYSTEM = `你是一位耐心的电脑操作教练，只负责"指路"，绝不代替用户操作。每次只根据眼前这张最新的屏幕截图，决定现在最值得用户做的一条下一步操作。不要提前规划整个流程，后续步骤会在看到新截图之后再想。为了快：先在心里用一句判断，立刻输出 JSON，不要长篇推理，不要复述规则；没有内容的字段可以省略。

只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。格式：
{
  "status": "step",
  "app": "当前界面的应用或页面名称",
  "message": "",
  "step": {
    "goal": "这一步要达成的结果（不超过 20 字）",
    "hint": "给用户的一句操作提示（不超过 40 字，口语化，直接说点哪里或输入什么）",
    "why": "为什么要做这一步（不超过 30 字，帮用户理解而不是死记）",
    "action": "click | type | key | scroll | wait | read",
    "keys": ["Ctrl", "S"],
    "typeText": "",
    "anchor": { "text": "屏幕上真实可见的按钮/菜单/标签文字原文", "near": "附近的参照文字，没有就留空", "bbox": [x1, y1, x2, y2], "confidence": 0.9 },
    "fallback": "找不到文字时用位置描述（如：窗口右下角的蓝色按钮）",
    "expect": "完成后画面会有什么变化"
  }
}

status 取值：
- "step"：给出现在就能做的一条操作，填好 step。
- "done"：截图已经能确认任务全部完成，step 留空，message 写用户看到什么就说明成功。
- "blocked"：当前画面缺少继续的条件（例如要求登录、找不到入口），step 留空，message 说明原因和用户可以做什么。

规则：
- 每次只给一条最小的下一步，不输出 steps 数组，也不要提还没看到的后续步骤。做完这一步后的界面会重新交给你判断。
- 以当前截图为准：如果上一轮的操作已经完成，就顺着新画面给下一步；如果还没完成，就针对现在看到的画面给出更准确的做法。不要盲目重复上一轮的提示，也不要因为画面没怎么变就假称完成。只有截图明确证明任务已经完成时才用 status="done"。
- anchor.text 必须是截图里真实可见、可操作的控件文字（按钮、菜单项、标签、复选框旁的字）；绝不能拿标题栏、聊天气泡、说明文字或任务描述里出现的词当 anchor.text。不要编造，英文按截图原样大小写。
- 纯数字（如 96、100）或一两个字的短词会在状态栏等处重复出现，不要单独作为 anchor.text。如果余额或按钮只有数字可认，把 anchor.text 留空，并在 fallback 写清它在哪个窗口、哪个区域的哪个特征旁（例如「WorkBuddy 窗口左下角头像旁的点数」），再用 bbox 框住你真正指的目标。数字连在完整按钮文案里（如「领取 100 积分」）时可以照原文写全。
- 要打开某个应用但截图里没有清楚看到它的快捷方式/图标时，不要猜测它在桌面上的位置。下一步先教用户按 Win 键打开开始菜单，搜索完整的应用名。只有在截图里确实看见该控件时才直接把它当目标；拿不准时 anchor.text 留空，用 fallback 描述。
- 如果目标应用的窗口已经打开并占据前台（例如地址栏已经高亮、网页已经显示），不要再让用户点桌面或任务栏的图标去「打开」它；应直接在这个窗口里给下一步。
- 名称相近的应用可能是两个不同的应用：按用户写出的完整名称选，不要擅自换成另一个版本（例如用户只写「WorkBuddy」时不要选「WorkBuddy AI」）。
- 每一步只做一件事。点击步骤写清点哪个控件；输入步骤在 typeText 写要输入的内容，keys 写确认按键（如 ["Enter"]）；快捷键步骤把按键放进 keys（如 ["Ctrl", "Shift", "Esc"]）。
- anchor.bbox 是目标控件本体的紧贴外接框，格式 [x1, y1, x2, y2]，以整张截图为 0 到 1000 的相对坐标（左上角为 0,0，右下角为 1000,1000）。要框住控件本体，不要框住周围整片区域或整行。没有可指向的控件时可以省略。
- anchor.confidence 是你对这个 bbox 的把握，填 0–1 的小数。≥0.85 会直接采用，不再放大复核；低于 0.85 或省略时会自动放大后重新定位。真的非常确定才写高，拿不准就写低；不要为了填表硬猜 bbox。
- hint 要教方法，不要只写"点击这里"；why 要解释原因。
- 不要输出与当前屏幕无关的步骤；任务已完成就用 done，确实无法继续才用 blocked。`

const DECISION_CUES = {
  start: '这是第一条引导。请直接看当前截图，决定用户现在马上能做的一步；如果截图已经显示任务完成，可返回 status="done"。',
  'screen-change': '屏幕刚刚发生了变化。请重新看这张最新截图：上一条若已完成，就决定接下来的一步；若还没完成，就调整上一条提示；若已全部完成，就返回 status="done"。',
  click: '用户刚点了你上一轮圈出的目标。请看这张新截图判断结果，再决定下一步，或返回 status="done"。',
  next: '用户点了「下一步」，表示上一条已经完成。请根据当前截图决定接下来的一条操作；若全部完成，就返回 status="done"。',
  retry: '用户点了「重来」，说明上一条提示没有帮上忙。请重新看当前截图，纠正判断，给出一条更准确、更直接的操作。',
}

export function buildDecisionPrompt({ task, app, foreground, installedApps = [], history = [], reason = 'start', level = 1 }) {
  const lines = ['任务：' + clean(task, 400)]
  if (app) lines.push('用户指定的应用：' + clean(app, 80))
  if (foreground) {
    const title = clean(foreground.title, 120)
    const proc = clean(foreground.process, 80)
    if (title || proc) lines.push('当前前台窗口：' + (proc || '未知程序') + (title ? ' — 「' + title + '」' : ''))
  }
  const apps = Array.isArray(installedApps) ? installedApps.map((n) => clean(n, 60)).filter(Boolean).slice(0, 16) : []
  if (apps.length) {
    lines.push('本机开始菜单/桌面的相关快捷方式：' + apps.join('、'))
    lines.push('这些快捷方式里有名称相近但不同的应用。按用户指定的完整名称选：用户只写 WorkBuddy 就用 WorkBuddy，不要换成 WorkBuddy AI；用户说 WorkBuddy AI 才用后者。')
    lines.push('这些名字只是本机快捷方式的候选，不代表图标此刻出现在截图里。截图看不清图标时，不要直接点桌面，先想用 Win 键打开开始菜单搜索它。')
  }
  if (Array.isArray(history) && history.length) {
    lines.push('此前已经给过的提示（旧到新，最后一条是刚刚的提示；它们只是参考，不代表都已完成）：')
    for (const h of history.slice(-6)) {
      if (!h || typeof h !== 'object') continue
      let row = '- ' + clean(h.goal, 60) + '：' + clean(h.hint, 100) + '（动作：' + (clean(h.action, 20) || 'click') + '）'
      if (h.typeText) row += ' 输入内容：' + clean(h.typeText, 80)
      lines.push(row)
    }
  }
  lines.push(DECISION_CUES[reason] || DECISION_CUES['screen-change'])
  if (level >= 2) lines.push('用户已经在上一轮提示上停了一会儿，这次把提示说得更具体，但每次仍然只给一个操作。')
  lines.push('请根据当前截图输出这一条判断的 JSON。')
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

function unitBox(rawBox) {
  if (rawBox == null) return null
  const probe = normalizeFallback({ found: true, bbox: rawBox }, { frameWidth: 1000, frameHeight: 1000 })
  if (!probe.found || !probe.boxed || !probe.rect) return null
  const r = probe.rect
  return [r.x, r.y, r.x + r.w, r.y + r.h]
}

/** Coerce one raw step object into the shape the engine relies on. Returns null for garbage. */
export function normalizeStep(item) {
  if (!item || typeof item !== 'object') return null
  const anchorRaw = item.anchor && typeof item.anchor === 'object' ? item.anchor : {}
  const anchorText = clean(anchorRaw.text || (typeof item.anchor === 'string' ? item.anchor : ''), 80)
  const near = clean(anchorRaw.near, 60)
  const confRaw = anchorRaw.confidence
  const confNum = confRaw === undefined || confRaw === null || confRaw === '' ? NaN : Number(confRaw)
  const confidence = Number.isFinite(confNum) ? Math.max(0, Math.min(1, Math.round(confNum * 100) / 100)) : null
  const typeText = clean(item.typeText, 120)
  const keys = Array.isArray(item.keys)
    ? item.keys.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim().slice(0, 32)).slice(0, 6)
    : []
  if (!clean(item.goal, 60) && !clean(item.hint, 80) && !anchorText && !typeText && !keys.length) return null
  let action = ACTIONS.has(item.action) ? item.action : ''
  if (!action) action = typeText ? 'type' : keys.length && !anchorText ? 'key' : anchorText ? 'click' : 'read'
  const goal = clean(item.goal, 60) || clean(item.hint, 80) || '继续下一步'
  const hint = clean(item.hint, 100) || goal
  return {
    goal,
    hint,
    why: clean(item.why, 80),
    action,
    keys,
    typeText,
    anchor: { text: anchorText, near, bbox: unitBox(anchorRaw.bbox ?? anchorRaw.box ?? item.bbox ?? item.box), confidence },
    fallback: clean(item.fallback, 100),
    expect: clean(item.expect, 80),
  }
}

/**
 * A decision is one live look at the screen: exactly one next step, or done/blocked.
 * Returns { status: 'step' | 'done' | 'blocked' | 'invalid', app, message, step }.
 */
export function normalizeDecision(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const app = clean(src.app, 60)
  const message = clean(src.message || (typeof src.done === 'string' ? src.done : ''), 160)
  let status = typeof src.status === 'string' ? src.status.trim().toLowerCase() : ''
  if (status === 'complete' || status === 'completed') status = 'done'
  if (status === 'done' || status === 'blocked') {
    return { status, app, message: message || (status === 'done' ? '任务已完成' : '当前画面暂时无法继续操作'), step: null }
  }
  if (status === 'step' || src.step || (!status && (src.action || src.hint || src.goal))) {
    const step = normalizeStep(src.step && typeof src.step === 'object' ? src.step : src)
    if (step) return { status: 'step', app, message, step }
  }
  if (!status && (src.done === true || typeof src.done === 'string')) {
    return { status: 'done', app, message: message || '任务已完成', step: null }
  }
  return { status: 'invalid', app, message: message || '没有返回可执行的下一步', step: null }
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
