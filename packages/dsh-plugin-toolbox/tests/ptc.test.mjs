import test from 'node:test'
import assert from 'node:assert/strict'
import { ArgumentGuard } from '../lib/ptc-guard.js'
import { installPtc } from '../lib/ptc-stream.js'

const phrase = '检查仓库操作规范'
const bad = JSON.stringify({ code: 'doNotExecute()', description: phrase.repeat(6) })
const unique = n => Array.from({ length: n }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
function scan(json, size = 1) {
  const parser = new ArgumentGuard()
  for (let i = 0; i < json.length; i += size) {
    const hit = parser.push(json.slice(i, i + size))
    if (hit) return hit
  }
}

test('length boundaries, surrogate pairs, escaped keys and unclosed strings', () => {
  for (const size of [1, 7, 8192]) {
    for (const [field, limit] of [['description', 256], ['justification', 512]]) {
      const text = unique(limit - 1) + '😀'
      assert.equal(scan(JSON.stringify({ [field]: text }), size), undefined)
      const wire = JSON.stringify({ [field]: text + '!' }).replace('😀', '\\ud83d\\ude00').replace('i', '\\u0069')
      assert.deepEqual(scan(wire.slice(0, -2), size), { field, reason: 'length', length: limit + 1 })
    }
  }
})

test('only direct fields count; huge code, nested strings and punctuation pass', () => {
  const code = (bad + '\\n\"').repeat(3000)
  const json = JSON.stringify({ code, args: [{ description: code }], timeoutMs: 100, ok: true, description: '★'.repeat(256) })
  assert.equal(scan(json, 137), undefined)
  assert.equal(scan(JSON.stringify({description: phrase.repeat(5)})), undefined)
  for (const size of [1, 3, 11, 1000]) {
    assert.deepEqual(scan(bad, size), { field: 'description', length: 48, reason: 'repeat' })
  }
  assert.equal(scan('{"code":bad,"description":"' + phrase.repeat(6)), undefined)
})

function harness(mode, identity = true) {
  const main = new WeakSet()
  const hooks = {}
  let dispose, section, enabled = true
  installPtc({
    inject: (_, init) => init({
      tools: { get: (name, scope) => scope === 'ptc' && name === 'run_code' },
      systemPrompt: { section: value => { section = value } },
    }),
    on: (name, fn) => { hooks[name] = fn },
    effect: fn => { dispose = fn() },
  }, () => mode, () => enabled, identity ? req => main.has(req) : undefined)
  function turn() {
    const controller = new AbortController()
    const position = { agent: { session: { id: 's' } }, signal: controller.signal, turn: 1, step: 1 }
    return {
      controller,
      error: (failure, override = {}) => hooks['agent/request-error']({ ...position, failure, ...override }, () => 'other'),
      async run(chunks, options = {}, marked = true) {
        hooks['agent/request'](position, () => ({}))
        const request = { signal: position.signal, sessionId: 's', tools: [{ name: 'run_code' }], ...options }
        if (marked) main.add(request)
        const output = hooks['llm/stream'](request, () => chunks)
        return Array.fromAsync(output)
      },
    }
  }
  return { dispose, turn, section, disable: () => { enabled = false } }
}
const delta = (text = bad, extra = {}) => ({ type: 'tool-call-delta', id: 'call', index: 0, name: 'run_code', argumentsDelta: text, ...extra })

test('prompt only applies to PTC; off, unrelated requests and unknown calls pass unchanged', async () => {
  const h = harness('off')
  assert.match(h.section.text({scope:'ptc'}), /Do not repeat/)
  assert.equal(h.section.text({scope:'native'}), '')
  h.disable()
  assert.equal(h.section.text({scope:'ptc'}), '')
  const chunk = delta()
  assert.equal((await h.turn().run([chunk]))[0], chunk)
  const t = harness('stop').turn()
  assert.equal((await t.run([chunk], { tools: [] }))[0], chunk)
  assert.equal((await t.run([chunk], { signal: new AbortController().signal }))[0], chunk)
  const other = [delta(bad, {name: 'different'}), delta(), {type:'text-delta', text:bad}]
  assert.deepEqual(await t.run(other), other)
})

test('retired observe mode passes through; active guard tracks interleaved blocks independently', async () => {
  const chunks = [delta(bad.slice(0, 13), {name: undefined}), delta(bad, {index:1,id:'b',name:'other'}), delta(bad.slice(13))]
  const multi = { tools: [{ name: 'run_code' }, { name: 'other' }] }
  assert.deepEqual(await harness('observe').turn().run(chunks, multi), chunks)
  await assert.rejects(harness('stop').turn().run(chunks, multi), /PTC 防护/)
})

test('close before retry, only one retry per turn, then stop even under always', async () => {
  const h = harness('retry'), a = h.turn(), b = h.turn()
  let closed = false
  async function* upstream() {
    try { yield delta(); assert.fail('unexpected read') } finally { closed = true }
  }
  const [finish] = await a.run(upstream())
  assert.ok(closed)
  assert.equal(finish.reason.kind, 'error')
  assert.equal(b.error(finish.reason.failure), 'other')
  assert.deepEqual(await a.error(finish.reason.failure), {kind:'retry'})
  assert.equal(a.error(finish.reason.failure), 'other')
  await assert.rejects(a.run([delta()]), /继续/)
  assert.equal((await b.run([delta()]))[0].type, 'finish')
  const good = delta('{"description":"ok"}')
  assert.deepEqual(await b.run([good]), [good])
})

test('stop, cancellation, upstream errors and unloading never initiate recovery', async () => {
  await assert.rejects(harness('stop').turn().run([delta()]), /PTC 防护/)
  const h = harness('retry'), t = h.turn()
  t.controller.abort()
  await assert.rejects(t.run([delta()]), { name: 'AbortError' })
  async function* broken() { throw new Error('upstream') }
  await assert.rejects(h.turn().run(broken()), /upstream/)
  h.dispose()
  assert.deepEqual(await h.turn().run([delta()]), [delta()])
})

test('unmarked helpers, mismatched sessions and missing identity API cannot spend recovery', async () => {
  const h = harness('retry'), t = h.turn()
  const chunks = [delta()]
  assert.deepEqual(await harness('retry', false).turn().run(chunks), chunks)
  assert.deepEqual(await t.run(chunks, {}, false), chunks)
  assert.deepEqual(await t.run(chunks, { sessionId: 'elsewhere' }), chunks)
  const [finish] = await t.run(chunks)
  const { failure } = finish.reason
  for (const wrong of [{ turn: 2 }, { step: 2 }, { agent: { session: { id: 'other' } } }]) {
    assert.equal(t.error(failure, wrong), 'other')
  }
  assert.deepEqual(await t.error(failure), { kind: 'retry' })
})

test('pi-ai empty start metadata: infer only a sole run_code, pass ambiguous blocks through', async () => {
  const h = harness('stop'), t = h.turn()
  const multi = { tools: [{ name: 'run_code' }, { name: 'other' }] }
  const chunks = [{ type: 'block-start', index: 0, blockType: 'tool-call' },
    delta(bad.slice(0, 13), { id: '', name: undefined }), delta(bad.slice(13), { id: '', name: undefined }),
    { type: 'block-end', index: 0 }]
  await assert.rejects(t.run(chunks), /PTC 防护/)
  assert.deepEqual(await t.run(chunks, multi), chunks)
  const unnamed = delta(bad, { name: undefined })
  await t.run([unnamed, unnamed, chunks.at(-1)], multi)
  await t.run([delta('x'.repeat(4097), { name: undefined }), delta()], multi)
  await t.run([delta('{'), delta(bad, { id: 'changed' })], multi)
  await t.run([unnamed], multi)
  await assert.rejects(t.run([unnamed, delta('')], multi), /PTC 防护/)
})
