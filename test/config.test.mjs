import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, DEFAULT_CONFIG } from '../lib/config.js'

test('normalizeConfig returns defaults for empty input', () => {
  const c = normalizeConfig()
  assert.equal(c.accent, DEFAULT_CONFIG.accent)
  assert.equal(c.ringRadius, 44)
  assert.equal(c.changeThreshold, 0.006)
  assert.equal(c.changeStableMs, 600)
  assert.equal(c.pauseHotkey, 'Ctrl+Alt+P')
  assert.equal(c.ocr.enabled, true)
  assert.equal(c.thinkTimeoutMs, 45000)
  assert.ok(Array.isArray(c.sensitivePatterns) && c.sensitivePatterns.includes('密码'))
})

test('normalizeConfig clamps and validates', () => {
  const c = normalizeConfig({
    accent: 'red',
    ringRadius: 500,
    watchIntervalMs: 1,
    changeThreshold: 9,
    changeStableMs: 99999,
    escalateMs: 10,
    reasoningEffort: 'turbo',
    pauseHotkey: '  Ctrl+Shift+Q ',
    thinkTimeoutMs: 1,
    ocr: { enabled: false, pythonPath: ' C:/py/python.exe ' },
    sensitivePatterns: ['密码', '', 42, 'Bank'],
  })
  assert.equal(c.accent, '#ff5a1f')
  assert.equal(c.ringRadius, 96)
  assert.equal(c.watchIntervalMs, 60)
  assert.equal(c.changeThreshold, 0.5)
  assert.equal(c.changeStableMs, 5000)
  assert.equal(c.escalateMs, 1500)
  assert.equal(c.reasoningEffort, 'low')
  assert.equal(c.pauseHotkey, 'Ctrl+Shift+Q')
  assert.equal(c.thinkTimeoutMs, 5000)
  assert.equal(c.ocr.enabled, false)
  assert.equal(c.ocr.pythonPath, 'C:/py/python.exe')
  assert.deepEqual(c.sensitivePatterns, ['密码', 'Bank'])
})

test('normalizeConfig accepts valid overrides', () => {
  const c = normalizeConfig({ accent: '#3B82F6', ringRadius: 60, reasoningEffort: 'high', provider: 'p', model: 'm', thinkTimeoutMs: 90000 })
  assert.equal(c.accent, '#3b82f6')
  assert.equal(c.ringRadius, 60)
  assert.equal(c.reasoningEffort, 'high')
  assert.equal(c.provider, 'p')
  assert.equal(c.model, 'm')
  assert.equal(c.thinkTimeoutMs, 90000)
})
