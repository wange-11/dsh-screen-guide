import test from 'node:test'
import assert from 'node:assert/strict'
import { HelperClient } from '../lib/helper-client.js'

test('a stopped helper rejects late calls instead of spawning another child', async () => {
  const helper = new HelperClient({ helperPath: 'unused-helper.js' })
  helper.stop()
  await assert.rejects(helper.call('info'), /native helper has been stopped/)
  assert.equal(helper.child, null)
})
