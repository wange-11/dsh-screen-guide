// Vision-model access through the DSH host services:
//   ctx.get('llm').stream(options)          — streaming chat completion
//   ctx.get('attachments').admitPromptContent(parts) — turns encoded images into durable refs
//   ctx.get('agentDefaultModel').currentSelection()  — the user's default route
//
// No API keys are handled here: everything goes through the host's configured
// provider/model, exactly like the built-in agent does.

export class VisionLLM {
  constructor({ ctx, config, log }) {
    this.ctx = ctx
    this.config = config
    this.log = log || { event() {} }
    this._route = null
  }

  _service(name) {
    try {
      if (this.ctx && typeof this.ctx.get === 'function') return this.ctx.get(name)
      return this.ctx ? this.ctx[name] : undefined
    } catch {
      return undefined
    }
  }

  async resolveRoute() {
    if (this._route) return this._route
    const cfg = this.config || {}
    if (cfg.provider && cfg.model) {
      this._route = { provider: cfg.provider, model: cfg.model, reasoningEffort: cfg.reasoningEffort || undefined, source: 'config' }
      return this._route
    }
    const sel = this._service('agentDefaultModel')
    try {
      const cur = sel && typeof sel.currentSelection === 'function' ? sel.currentSelection() : null
      if (cur && cur.provider && cur.model) {
        this._route = {
          provider: String(cur.provider),
          model: String(cur.model),
          reasoningEffort: cfg.reasoningEffort || undefined,
          source: 'agentDefaultModel',
        }
        return this._route
      }
    } catch { /* fall through */ }

    const llm = this._service('llm')
    if (llm && typeof llm.listProviders === 'function') {
      try {
        const providers = await llm.listProviders()
        const list = Array.isArray(providers) ? providers : []
        for (const p of list) {
          const pid = typeof p === 'string' ? p : p && (p.id || p.provider || p.name)
          if (!pid) continue
          let models = []
          try { models = await llm.listModels(pid) } catch { models = [] }
          const first = Array.isArray(models) ? models[0] : null
          const mid = typeof first === 'string' ? first : first && (first.id || first.model || first.name)
          if (mid) {
            this._route = { provider: String(pid), model: String(mid), reasoningEffort: cfg.reasoningEffort || undefined, source: 'listProviders' }
            return this._route
          }
        }
      } catch { /* fall through */ }
    }
    throw new Error('没有可用的大模型路由：请在 DSH 设置里配置默认模型，或在插件配置里指定 provider/model')
  }

  /**
   * One vision call. Returns { text, ms, route }.
   * @param {{system:string, prompt:string, jpegBase64:string, maxTokens?:number, temperature?:number, timeoutMs?:number, signal?:AbortSignal, tag?:string}} opts
   */
  async ask(opts) {
    const { system, prompt, jpegBase64, maxTokens = 1400, temperature = 0.1, tag = 'llm' } = opts
    const timeoutMs = opts.timeoutMs || 45000
    const t0 = Date.now()
    const route = await this.resolveRoute()
    const llm = this._service('llm')
    if (!llm || typeof llm.stream !== 'function') throw new Error('宿主 llm 服务不可用')
    const attachments = this._service('attachments')
    if (!attachments || typeof attachments.admitPromptContent !== 'function') {
      throw new Error('宿主 attachments 服务不可用，无法把截图交给视觉模型')
    }

    const parts = await attachments.admitPromptContent([
      { type: 'text', text: prompt },
      { type: 'image', data: jpegBase64, mediaType: 'image/jpeg' },
    ])

    const options = {
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: parts }],
      maxTokens,
      temperature,
    }
    if (route.reasoningEffort) options.reasoningEffort = route.reasoningEffort

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort()
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    let text = ''
    let reasoningChars = 0
    let usage = null
    let finish = null
    try {
      for await (const chunk of llm.stream({ ...options, signal: controller.signal })) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' || chunk.type === 'text_delta') {
          if (typeof chunk.text === 'string') text += chunk.text
          else if (typeof chunk.delta === 'string') text += chunk.delta
        } else if (chunk.type === 'reasoning-delta' || chunk.type === 'reasoning_delta') {
          const part = typeof chunk.text === 'string' ? chunk.text : (typeof chunk.delta === 'string' ? chunk.delta : '')
          reasoningChars += part.length
        } else if (chunk.type === 'usage') {
          usage = chunk.usage || null
        } else if (chunk.type === 'error') {
          throw new Error('llm error: ' + JSON.stringify(chunk.error || chunk.failure || chunk).slice(0, 200))
        } else if (chunk.type === 'finish') {
          finish = chunk.reason || chunk.finish || null
        }
      }
    } catch (err) {
      const msg = String((err && err.message) || err)
      if (controller.signal.aborted && !(opts.signal && opts.signal.aborted)) {
        throw new Error(`视觉模型超时（${timeoutMs}ms，${route.provider}/${route.model}）`)
      }
      throw new Error(msg.slice(0, 240))
    } finally {
      clearTimeout(timer)
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
    }

    const kind = finish && (finish.kind || finish.type || finish)
    if (kind === 'error') throw new Error('视觉模型返回错误：' + JSON.stringify(finish).slice(0, 200))
    if (kind === 'aborted') throw new Error('视觉模型调用被中止')

    const ms = Date.now() - t0
    this.log.event('llm', { tag, provider: route.provider, model: route.model, effort: route.reasoningEffort || '', ms, chars: text.length, reasoningChars, finish: kind || '', outTokens: usage && Number.isFinite(usage.outputTokens) ? usage.outputTokens : null })
    return { text, ms, route, finish: kind || '', reasoningChars, usage }
  }
}
