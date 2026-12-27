import test from 'node:test'
import assert from 'node:assert/strict'
import { LayeredWindow } from '../helper/windows.js'

test('layered helper windows opt out of screen capture', { skip: process.platform !== 'win32' }, (t) => {
  const win = new LayeredWindow({ width: 64, height: 64 })
  t.after(() => win.destroy())
  assert.equal(win.captureExcluded, true) // WDA_EXCLUDEFROMCAPTURE accepted
})
