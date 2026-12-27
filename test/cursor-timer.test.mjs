import test from 'node:test'
import assert from 'node:assert/strict'
import { GuideCursor } from '../helper/cursor.js'

test('changing the cursor radius keeps exactly one animation interval alive', () => {
  const cursor = new GuideCursor({ radius: 44 })
  const setIntervalReal = globalThis.setInterval
  const clearIntervalReal = globalThis.clearInterval
  const active = new Set()
  let created = 0
  let cleared = 0
  globalThis.setInterval = (fn, ms) => {
    const handle = setIntervalReal(fn, ms)
    active.add(handle)
    created++
    return handle
  }
  globalThis.clearInterval = (handle) => {
    if (active.delete(handle)) cleared++
    clearIntervalReal(handle)
  }
  try {
    cursor._render = () => {}
    cursor._present = () => {}
    cursor.show(500, 500, { radius: 24 })
    const first = cursor.timer
    cursor.show(500, 500, { radius: 89 })
    assert.notEqual(cursor.timer, first)
    assert.equal(created, 2)
    assert.equal(cleared, 1)
    assert.equal(active.size, 1)
  } finally {
    cursor.destroy()
    for (const handle of active) clearIntervalReal(handle)
    active.clear()
    globalThis.setInterval = setIntervalReal
    globalThis.clearInterval = clearIntervalReal
  }
})
