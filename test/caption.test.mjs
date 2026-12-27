import test from 'node:test'
import assert from 'node:assert/strict'
import { CaptionWindow } from '../helper/caption.js'
import { WM } from '../helper/windows.js'

const lp = (x, y) => ((y & 0xffff) << 16) | (x & 0xffff)

function bareCaption() {
  const c = Object.create(CaptionWindow.prototype)
  c.hitRects = [{ id: 'stay', x: 10, y: 20, w: 100, h: 40 }, { id: 'stop', x: 120, y: 20, w: 100, h: 40 }]
  c.hover = null
  c.pressed = null
  c.visible = true
  c.winX = 1000
  c.winY = 500
  c.win = null
  c.dotTimer = null
  c.fired = []
  c.onButton = (id) => c.fired.push(id)
  c._present = () => {}
  return c
}

test('a caption button only fires when the same button sees both down and up', () => {
  const c = bareCaption()
  c._onMessage(WM.LBUTTONUP, 0, lp(30, 30))
  assert.deepEqual(c.fired, []) // no held press from another window or an orphan up

  c._onMessage(WM.LBUTTONDOWN, 0, lp(30, 30)) // stay
  assert.equal(c.pressed, 'stay')
  c._onMessage(WM.LBUTTONUP, 0, lp(150, 30)) // moved onto stop before release
  assert.deepEqual(c.fired, [])
  assert.equal(c.pressed, null)

  c._onMessage(WM.LBUTTONDOWN, 0, lp(30, 30))
  c._onMessage(WM.LBUTTONUP, 0, lp(30, 30))
  assert.deepEqual(c.fired, ['stay'])

  c._onMessage(WM.LBUTTONDOWN, 0, lp(30, 30))
  c._onMessage(WM.LBUTTONUP, 0, lp(500, 500)) // released outside
  c._onMessage(WM.LBUTTONDOWN, 0, lp(500, 500)) // press starts outside
  c._onMessage(WM.LBUTTONUP, 0, lp(30, 30))
  assert.deepEqual(c.fired, ['stay'])

  c.pressed = 'stay'
  c.set({ mode: 'hint', title: 'new caption' })
  assert.equal(c.pressed, null) // a content change drops the old press
  c.pressed = 'stop'
  c.hide()
  assert.equal(c.pressed, null)
})

test('screenPointHit ignores points above the caption or outside its buttons', () => {
  const c = bareCaption()
  assert.equal(c.screenPointHit(1020, 530), true)
  assert.equal(c.screenPointHit(900, 530), false)
  assert.equal(c.screenPointHit(1020, 600), false)
  c.visible = false
  assert.equal(c.screenPointHit(1020, 530), false)
})
