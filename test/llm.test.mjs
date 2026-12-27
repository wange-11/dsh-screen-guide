import test from 'node:test'
import assert from 'node:assert/strict'
import { VisionLLM } from '../lib/llm.js'

test('VisionLLM keeps reasoning separate from answer text and logs usage/finish', async () => {
  const events = []
  const thinking = '先仔细看一下截图'
  const answer = '{"found":true}'
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          async *stream() {
            yield { type: 'reasoning-delta', index: 0, text: thinking }
            yield { type: 'text-delta', index: 1, text: answer }
            yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 21, reasoningTokens: 7 } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      }
      if (name === 'attachments') return { admitPromptContent: async (parts) => parts }
      return null
    },
  }
  const log = { event: (name, data) => events.push({ name, data }) }
  const llm = new VisionLLM({ ctx, config: { provider: 'test', model: 'vision', reasoningEffort: 'low' }, log })
  const res = await llm.ask({ system: 's', prompt: 'p', jpegBase64: 'ZmFrZQ==', maxTokens: 800, tag: 'fallback' })
  assert.equal(res.text, answer)
  assert.equal(res.reasoningChars, thinking.length)
  assert.equal(res.finish, 'stop')
  assert.equal(res.usage.outputTokens, 21)
  const ev = events.find((e) => e.name === 'llm')
  assert.equal(ev.data.chars, answer.length)
  assert.equal(ev.data.reasoningChars, thinking.length)
  assert.equal(ev.data.finish, 'stop')
  assert.equal(ev.data.outTokens, 21)
})
