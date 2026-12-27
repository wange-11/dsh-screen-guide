import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listShortcutNames, relatedInstalledApps } from '../lib/apps.js'

test('listShortcutNames walks Start Menu subfolders and ignores non-shortcut files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-screen-guide-apps-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const sub = path.join(root, 'Tencent', 'WorkBuddy')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(sub, 'WorkBuddy.lnk'), '')
  fs.writeFileSync(path.join(root, 'WorkBuddy AI.lnk'), '')
  fs.writeFileSync(path.join(root, 'WorkBuddy.lnk'), '')
  fs.writeFileSync(path.join(root, 'notes.txt'), '')
  assert.deepEqual(listShortcutNames([root]).sort(), ['WorkBuddy', 'WorkBuddy AI'].sort())
})

test('relatedInstalledApps puts the exact named WorkBuddy before the look-alike AI edition', () => {
  const names = ['WorkBuddy AI', 'WorkBuddy', 'WeChat', 'Notion']
  const domestic = relatedInstalledApps('打开 WorkBuddy 领取每日 100 积分', '', names)
  assert.equal(domestic[0], 'WorkBuddy')
  assert.ok(domestic.includes('WorkBuddy AI'))
  assert.ok(!domestic.includes('WeChat'))
  const international = relatedInstalledApps('打开 WorkBuddy AI 签到', 'WorkBuddy AI', names)
  assert.equal(international[0], 'WorkBuddy AI')
})
