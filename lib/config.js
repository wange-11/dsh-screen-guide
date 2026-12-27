// Plugin configuration: defaults + tolerant normalisation of user config
// (cordis.patch.yml `config:` block or tests).

export const DEFAULT_CONFIG = {
  // Model route. Empty provider/model = follow the host's default agent model.
  provider: '',
  model: '',
  reasoningEffort: 'low', // planner / fallback calls: low keeps latency down

  planMaxSteps: 8,
  watchIntervalMs: 140, // change-detection poll interval
  changeThreshold: 0.006, // mean luminance delta (0..1) that counts as "interface changed"; small popups measure ~0.01
  advanceThreshold: 0.035, // bigger delta that alone can mark a step as done
  settleMs: 120, // wait after a change so transition animations can finish
  retrySettleMs: 220, // second look when the first OCR pass finds nothing
  suppressMs: 320, // ignore change detections right after our own overlay updates
  idleSkipMs: 2500, // skip screen reads while the user has not touched mouse/keyboard
  idleProbeMs: 1500, // even while idle, re-check the screen this often (input-free changes)
  escalateMs: 6000, // no progress -> hint level 2 (keycaps / more specific)
  escalate2Ms: 14000, // still no progress -> hint level 3 (full walkthrough of the step)

  pauseHotkey: 'Ctrl+Alt+P',
  autoAdvance: true,
  fallbackToVision: true,
  visionTimeoutMs: 30000,
  planTimeoutMs: 45000,

  accent: '#ff5a1f',
  ringRadius: 44,

  ocr: {
    enabled: true,
    pythonPath: '',
  },

  caption: {
    showWhy: true,
    showKeys: true,
  },

  // Foreground windows matching these (title or process) pause the guide.
  sensitivePatterns: [
    '密码', '支付', '银行', '网银', '远程桌面', '支付宝', '微信支付', 'PayPal',
    'AnyDesk', 'TeamViewer', '1Password', 'Bitwarden', 'KeePass',
  ],
}

function num(v, fallback, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function bool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback
}

function str(v, fallback, maxLen = 200) {
  if (typeof v !== 'string') return fallback
  const s = v.trim()
  return s ? s.slice(0, maxLen) : fallback
}

/** Merge user config over defaults, coercing and clamping every field. */
export function normalizeConfig(input) {
  const c = input && typeof input === 'object' ? input : {}
  const d = DEFAULT_CONFIG
  const ocr = c.ocr && typeof c.ocr === 'object' ? c.ocr : {}
  const caption = c.caption && typeof c.caption === 'object' ? c.caption : {}
  const accent = /^#[0-9a-fA-F]{6}$/.test(String(c.accent || '')) ? String(c.accent).toLowerCase() : d.accent
  const sensitive = Array.isArray(c.sensitivePatterns)
    ? c.sensitivePatterns.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 40)).slice(0, 60)
    : d.sensitivePatterns
  return {
    provider: str(c.provider, d.provider),
    model: str(c.model, d.model),
    reasoningEffort: ['', 'low', 'medium', 'high', 'xhigh', 'max'].includes(c.reasoningEffort)
      ? c.reasoningEffort
      : d.reasoningEffort,
    planMaxSteps: Math.round(num(c.planMaxSteps, d.planMaxSteps, 2, 16)),
    watchIntervalMs: Math.round(num(c.watchIntervalMs, d.watchIntervalMs, 60, 1000)),
    changeThreshold: num(c.changeThreshold, d.changeThreshold, 0.002, 0.5),
    advanceThreshold: num(c.advanceThreshold, d.advanceThreshold, 0.004, 0.5),
    settleMs: Math.round(num(c.settleMs, d.settleMs, 0, 2000)),
    retrySettleMs: Math.round(num(c.retrySettleMs, d.retrySettleMs, 0, 3000)),
    suppressMs: Math.round(num(c.suppressMs, d.suppressMs, 0, 3000)),
    idleSkipMs: Math.round(num(c.idleSkipMs, d.idleSkipMs, 0, 60000)),
    idleProbeMs: Math.round(num(c.idleProbeMs, d.idleProbeMs, 100, 60000)),
    escalateMs: Math.round(num(c.escalateMs, d.escalateMs, 1500, 120000)),
    escalate2Ms: Math.round(num(c.escalate2Ms, d.escalate2Ms, 3000, 300000)),
    pauseHotkey: str(c.pauseHotkey, d.pauseHotkey, 60),
    autoAdvance: bool(c.autoAdvance, d.autoAdvance),
    fallbackToVision: bool(c.fallbackToVision, d.fallbackToVision),
    visionTimeoutMs: Math.round(num(c.visionTimeoutMs, d.visionTimeoutMs, 3000, 120000)),
    planTimeoutMs: Math.round(num(c.planTimeoutMs, d.planTimeoutMs, 5000, 180000)),
    accent,
    ringRadius: Math.round(num(c.ringRadius, d.ringRadius, 24, 96)),
    ocr: {
      enabled: bool(ocr.enabled, d.ocr.enabled),
      pythonPath: str(ocr.pythonPath, d.ocr.pythonPath, 400),
    },
    caption: {
      showWhy: bool(caption.showWhy, d.caption.showWhy),
      showKeys: bool(caption.showKeys, d.caption.showKeys),
    },
    sensitivePatterns: sensitive,
  }
}
