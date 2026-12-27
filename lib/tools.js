// Agent tools registered with the DSH host (ctx.tools.register).
// The chat model calls screen_guide_start when the user asks to be taught a
// computer operation; everything after that runs inside GuideEngine so the
// guidance loop never waits for the chat model.

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
}

function text(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

export function createToolDefinitions({ engine, config, log, checkOcr, installOcr }) {
  const startTool = {
    name: 'screen_guide_start',
    description:
      '开启"屏幕引导"教学：读取用户当前屏幕，用动态圆圈高亮应该点击的位置，并在屏幕底部悬浮小窗里提示该按哪些键，一步步引导用户自己完成电脑操作（安装软件、写代码、改设置、做题等）。'
      + '当用户问"怎么装/怎么做/教我/帮我看看怎么操作"这类需要动手操作电脑的问题时调用；纯概念问答、闲聊不要调用。'
      + '调用后请用一两句话告诉用户：看屏幕，跟着圆圈和底部提示自己操作；需要时可以调用 screen_guide_status 查看进度，或 screen_guide_control 控制（next/retry/stop/pause/resume）。',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '用户想学会的电脑操作，一句话说清目标，例如"安装 Python 并勾选 Add Python to PATH"' },
        app: { type: 'string', description: '可选：用户指定的应用或窗口名' },
      },
      required: ['task'],
      additionalProperties: false,
    },
    timeoutMs: 120000,
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => text(value && value.ok ? renderStart(value) : `引导启动失败：${value && value.error ? value.error : '未知错误'}`) },
    async execute(args) {
      return engine.start({ task: args.task, app: args.app })
    },
  }

  const statusTool = {
    name: 'screen_guide_status',
    description: '查看屏幕引导的当前状态：进行到第几步、当前提示、是否暂停、最近几次界面切换的响应耗时（p50/p90）等。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 15000,
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => text(value) },
    async execute() {
      return engine.status()
    },
  }

  const controlTool = {
    name: 'screen_guide_control',
    description: '控制进行中的屏幕引导。action：next=进入下一步；retry=重新定位当前步；pause=暂停（隐藏高亮）；resume=继续；stop=结束引导。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['next', 'retry', 'pause', 'resume', 'stop'], description: '控制动作' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    timeoutMs: 60000,
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => text(value) },
    async execute(args) {
      return engine.control(args.action, { source: 'tool' })
    },
  }

  const setupTool = {
    name: 'screen_guide_setup',
    description: '检查或安装屏幕引导的本地 OCR 依赖（Windows 自带 OCR 的 Python 绑定）。action=check 只检查；action=install 创建私有 venv 并安装（约 1 分钟，只需一次）。没有 OCR 时引导仍可用，但界面切换只能靠视觉模型兜底，速度更慢。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check', 'install'], description: 'check 或 install' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    timeoutMs: 240000,
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => text(value) },
    async execute(args) {
      if (args.action === 'install') return installOcr()
      return checkOcr()
    },
  }

  return [startTool, statusTool, controlTool, setupTool]
}

function renderStart(value) {
  const steps = Array.isArray(value.steps) ? value.steps : []
  const cur = value.current
  const lines = [
    `屏幕引导已开启（共 ${steps.length} 步，规划耗时 ${value.planMs ?? '?'} ms${value.grounded === false ? '，第一步暂未定位到目标' : ''}）。`,
  ]
  if (cur) {
    lines.push(`第 ${cur.index}/${cur.total} 步：${cur.hint}${cur.why ? `（${cur.why}）` : ''}`)
    if (cur.keys && cur.keys.length) lines.push(`按键提示：${cur.keys.join(' + ')}`)
  }
  if (value.latency && value.latency.totalMs != null) {
    lines.push(`首屏定位耗时：${value.latency.totalMs} ms（来源：${value.latency.source}）`)
  }
  lines.push('请告诉用户：看屏幕，跟着动态圆圈和底部小窗的提示自己操作；做对了会自动进入下一步。')
  return lines.join('\n')
}
