import assert from 'node:assert/strict'
import test from 'node:test'
import { installSessionRead } from '../lib/session-read.js'

const text = text => ({ type: 'text', text })
const human = value => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [text(value)] } })
const answer = (...content) => ({ type: 'assistant/message', data: { message: { source: { kind: 'model' }, content } } })
const denied = /Session not found or not accessible/

function setup(rows = []) {
  const header = { id: 'session-test', cwd: 'C:/one' }
  const session = { id: 'caller', header: { cwd: header.cwd } }
  const controller = new AbortController()
  const exec = { signal: controller.signal, agent: { session } }
  let source, dispose
  const state = { mode: 'read-only', enabled: true, opened: 0, closed: 0, reads: 0, live: undefined, header, stored: header,
    callerSpace: 'ws', targetSpace: 'ws' }
  const events = () => rows.map((row, seq) => ({ ...row, seq, time: 100 + seq }))
  const host = {
    effect: fn => { dispose = fn() },
    tools: { include(value) { source = value; return () => { source = undefined } } },
    sessions: { get: () => state.live },
    workspaceRegistry: {
      resolveBySession(id) {
        const owner = id === header.id ? state.targetSpace : id === session.id ? state.callerSpace : undefined
        return owner ? { id: owner, getSessionHeaders: () => [header] } : undefined
      },
      archivedSessionIds: [header.id],
    },
    sandboxPolicy: { resolve: request => { assert.equal(request.session, session); return { mode: state.mode } } },
    sessionPersistence: {
      async open(id, access, options) {
        state.opened++
        assert.equal(id, header.id)
        assert.equal(access, 'read')
        assert.equal(options.signal, exec.signal)
        return {
          header: state.stored,
          async read(offset, length, { signal }) {
            assert.equal(signal, exec.signal)
            state.reads++
            state.duringRead?.()
            return { events: events() }
          },
          async close() { state.closed++ },
        }
      },
    },
  }
  installSessionRead({ inject: (_, fn) => fn(host) }, () => state.enabled)
  const tool = source.get('session_read')
  const run = args => tool.execute({ sessionId: header.id, ...args }, exec)
  return { state, tool, run, source, exec, controller, dispose, host, events }
}

test('one opt-in binding, including stale handles and unload', async () => {
  const { state, run, source, tool, dispose } = setup()
  assert.deepEqual(source.getAll(), [tool])
  assert.deepEqual(tool.parameters.required, ['sessionId'])
  assert.deepEqual(Object.keys(tool.parameters.properties), ['sessionId', 'view', 'limit', 'cursor'])
  state.enabled = false
  assert.deepEqual(source.getAll(), [])
  assert.equal(source.get('session_read'), undefined)
  await assert.rejects(run(), denied)
  state.enabled = true
  assert.deepEqual((await run()).entries, [])
  dispose()
  await assert.rejects(run(), denied)
  assert.deepEqual(source.getAll(), [])
})

test('rejects invalid or extraneous arguments before any open', async () => {
  const { run, state, tool, exec } = setup()
  for (const args of [{ sessionId: '' }, { sessionId: '../x' }, { sessionId: 'caller' }, { view: 'raw' },
    { workspaceId: 'ws' }, { mode: 'danger-full-access' }, { cursor: 'before:-1' }, { cursor: 'from:9007199254740992' },
    { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: null }]) await assert.rejects(run(args))
  await assert.rejects(tool.execute({}, exec))
  assert.equal(state.opened, 0)
})

test('missing, unbound and unauthorized IDs are indistinguishable; Full Access reads archived sessions', async () => {
  const { run, state, tool, exec } = setup([human('ok')])
  await assert.rejects(run({ sessionId: 'missing' }), denied)
  await assert.rejects(tool.execute({ sessionId: state.header.id }, { signal: exec.signal }), denied)
  state.callerSpace = 'different'
  for (const mode of ['read-only', 'workspace-write', undefined]) {
    state.mode = mode
    await assert.rejects(run(), denied)
  }
  assert.equal(state.opened, 0)
  state.mode = 'danger-full-access'
  const result = await run()
  assert.equal(result.workspaceId, 'ws')
  assert.equal(result.archived, true)
  assert.equal(result.entries[0].text, 'ok')
  assert.equal(state.closed, 1)
})

test('workspace membership, not cwd, controls access and is rechecked after reading', async () => {
  for (const mode of ['read-only', 'workspace-write']) {
    const { state, run } = setup()
    state.mode = mode
    state.header.cwd = 'C:/second-root'
    assert.equal((await run()).workspaceId, 'ws')
    state.callerSpace = undefined
    await assert.rejects(run(), denied)
    state.callerSpace = 'ws'
    state.duringRead = () => { state.callerSpace = 'moved' }
    await assert.rejects(run(), denied)
    state.mode = 'danger-full-access'
    state.duringRead = () => { state.targetSpace = undefined }
    await assert.rejects(run(), denied)
    await assert.rejects(run(), denied)
    assert.equal(state.opened, 3)
    assert.equal(state.closed, 3)
  }
})

test('rechecks opened identity, permissions, cancellation and release even on failure', async () => {
  const { state, run, controller } = setup()
  state.stored = { ...state.header, cwd: 'C:/two' }
  await assert.rejects(run(), denied)
  assert.equal(state.reads, 0)
  state.stored = state.header
  state.mode = 'danger-full-access'
  state.callerSpace = 'different'
  state.duringRead = () => { state.mode = 'workspace-write' }
  await assert.rejects(run(), denied)
  state.mode = 'danger-full-access'
  state.duringRead = () => { throw new Error('secret storage path') }
  await assert.rejects(run(), denied)
  state.duringRead = () => controller.abort(new Error('cancelled'))
  await assert.rejects(run(), error => error === controller.signal.reason)
  await assert.rejects(run(), error => error === controller.signal.reason)
  assert.equal(state.closed, 4)
  assert.equal(state.opened, 4)
})

test('live projection excludes injected messages, reasoning, tool bodies and private metadata', async () => {
  const { run, state, events } = setup([human('question'),
    { type: 'system/message', data: { message: { content: [text('hidden')] } } },
    { type: 'user/message', data: { source: { kind: 'injection' }, content: [text('hidden')] } },
    answer({ type: 'reasoning', text: 'hidden' }, { type: 'tool-call', arguments: 'hidden' }),
    { type: 'tool/call', data: { callId: 'id', name: 'run_code', arguments: JSON.stringify({ code: 'hidden', description: 'check' }) } },
    { type: 'tool/result', data: { message: { toolCallId: 'id', isError: true, content: [text('hidden')] }, error: { code: 'FAIL', reason: 'hidden' } } },
    answer(text('reply'), { type: 'file', attachment: 'hidden' }),
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'STOP', message: 'hidden' } } } },
  ])
  state.live = { header: state.header, readEvents: async () => events() }
  assert.deepEqual((await run()).entries.map(e => e.seq), [0, 6])
  assert.deepEqual((await run({ view: 'user' })).entries.map(e => e.text), ['question'])
  const result = await run({ view: 'timeline' })
  assert.deepEqual(result.entries.map(e => e.text), ['question', 'run_code (id): check', 'id: error FAIL', 'reply\n[file]', 'error STOP'])
  assert.doesNotMatch(JSON.stringify(result), /hidden/)
  assert.equal(state.opened, 0)
})

test('pages remain chronological and stable across new appends and sparse events', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => i % 2 ? answer() : human(String(i)))
  const { run } = setup(rows)
  const latest = await run()
  assert.equal(latest.entries.length, 20)
  assert.equal(latest.entries[0].seq, 6)
  assert.equal(latest.newer, undefined)
  rows.push(human('new'))
  const first = await run({ cursor: latest.older })
  assert.deepEqual(first.entries.map(e => e.seq), [0, 2, 4])
  assert.equal(first.older, undefined)
  assert.deepEqual((await run({ cursor: first.newer })).entries, latest.entries)
  assert.deepEqual((await run({ cursor: 'start', limit: 3 })).entries, first.entries)
  assert.equal((await run({ cursor: 'from:4', limit: 1 })).entries[0].seq, 4)
  assert.equal((await run({ cursor: 'before:4', limit: 1 })).entries[0].seq, 2)
})

test('a single huge message can be reconstructed in both directions under the JSON byte budget', async () => {
  const value = '中'.repeat(3599) + '😀' + '\u0000'.repeat(12000) + '尾'
  const { run } = setup([human(value)])
  for (const direction of ['older', 'newer']) {
    let cursor = direction === 'older' ? 'end' : 'start'
    const parts = []
    do {
      const result = await run({ cursor })
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 24 * 1024)
      assert.ok(result.entries.length && parts.length < 10)
      assert.ok(result.entries.every(entry => entry.text.isWellFormed()))
      if (direction === 'older') parts.unshift(...result.entries)
      else parts.push(...result.entries)
      cursor = result[direction]
    } while (cursor)
    assert.equal(parts.map(part => part.text).join(''), value)
    assert.ok(parts.every((part, i) => part.part === i && part.parts === parts.length))
  }
})
