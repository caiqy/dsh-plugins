import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../lib/index.js'

test('the host can expose every toolbox switch as an editable settings field', () => {
  const fields = Config.dict
  assert.deepEqual(Object.keys(fields).sort(), ['allowForceRestart', 'ptcGuard', 'ptcMaxRetries', 'ptcPrompt', 'sessionRead'])
  assert.equal(Config({}).sessionRead.get(), false)
  for (const [key, field] of Object.entries(fields)) {
    assert.equal(field.meta.volatile, true, `${key} is invisible to host settings without volatile metadata`)
  }
})

test('automatic retries default to three and require an integer from one through five', () => {
  assert.equal(Config({}).ptcMaxRetries.get(), 3)
  for (const ptcMaxRetries of [1, 2, 3, 4, 5]) assert.equal(Config({ ptcMaxRetries }).ptcMaxRetries.get(), ptcMaxRetries)
  for (const ptcMaxRetries of [0, 6, 1.5, -1, '3']) assert.throws(() => Config({ ptcMaxRetries }))
})
