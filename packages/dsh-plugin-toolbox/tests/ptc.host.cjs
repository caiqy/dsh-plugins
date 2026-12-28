// Offline: the installed AgentLoop dispatches events itself. Sessions stay in memory.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const load = name => require(require.resolve('@deepseek-ai/' + name, { paths: [process.env.DSH_INSTALL_DIR] }))
const { Context } = load('cordis')
const { PtcToolRegistry } = load('dsh-tool-registry-ptc')
const plugin = require('../lib/index.js')

async function check(mode) {
  const ctx = new Context()
  try {
    ctx.provide('profileContext', { installAnchor: join(process.env.DSH_INSTALL_DIR, 'package.json') })
    for (const service of ['session-data-persisted', 'session-store', 'session-projection', 'agent',
      'system-prompt', 'tools', 'llm', 'agent-loop']) {
      await ctx.plugin(load('dsh-' + service).default)
    }
    new PtcToolRegistry(ctx, { name: 'run_code', runtime: {
      language: 'typescript', resolve() { assert.fail('never execute incomplete calls') },
    } }).mountRoot()
    await ctx.plugin(load('dsh-llm-retry'))
    const retryPolicy = { mode, retryableCodes: ['NETWORK'], maxRetries: 1, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 }
    let script, closed, baseline
    ctx.llm.registerAdapter(['local'], {
      providerInfo: id => ({ id, name: id }),
      providerRetryPolicy: () => retryPolicy,
      prepareCall: async (provider, id) => ({ model: { provider, id, name: id },
        async *stream(request) {
          try {
            assert.deepEqual(request.tools.map(t => t.name), ['run_code'])
            const contents = request.messages.map(message => message.content)
            baseline ??= contents
            assert.deepEqual(contents, baseline, 'guard must not change the host prompt, including retries')
            const action = script.shift()
            if (!action) throw new Error('unexpected extra model request')
            if (action === 'network') {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'NETWORK', message: 'offline probe' } } }
            } else if (action === 'ok') {
              yield { type: 'block-start', index: 0, blockType: 'text' }
              yield { type: 'text-delta', index: 0, text: 'ok' }
              yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
              yield { type: 'finish', reason: { kind: 'stop' } }
            } else {
              yield { type: 'block-start', index: 0, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index: 0, id: '', argumentsDelta: '{"description":"' + 'abcdefgh'.repeat(6) }
              assert.fail('must close upstream')
            }
          } finally { closed++ }
        },
      }),
    })
    async function run(...attempts) {
      closed = 0
      script = [...attempts]
      const handle = await ctx.agents.create({ agentOptions: { provider: 'local', model: 'mock' } })
      try {
        handle.agent.followup({ content: [{ type: 'text', text: 'probe' }], source: { kind: 'user' } })
        await handle.agent.whenIdle()
        const events = await handle.agent.session.readEvents()
        const reason = events.find(e => e.type === 'turn/end').data.reason
        assert.equal(reason.kind, attempts.at(-1) === 'ok' ? 'completed' : 'error', JSON.stringify(reason))
        assert.equal(closed, attempts.length)
        assert.equal(script.length, 0)
        assert.ok(!events.some(e => e.type === 'tool/call'))
        const retries = events.filter(e => e.type === 'llm/retry').map(e => e.data)
        assert.equal(events.filter(e => e.type === 'llm/retry-started').length, attempts.length - 1)
        assert.equal(retries.length, attempts.length - 1)
        return { reason, retries }
      } finally { await handle.dispose() }
    }
    // Establish the official PTC prompt before loading even a legacy profile with ptcPrompt enabled.
    await run('ok')
    const fiber = await ctx.plugin(plugin, { ptcGuard: 'retry', ptcPrompt: true })
    await run('ok')
    assert.equal((await run('network', 'ok')).retries[0].failure.code, 'NETWORK')
    assert.equal((await run('bad', 'ok')).retries[0].failure.code, 'TOOLBOX_PTC_REPETITION')
    const { reason, retries } = await run('bad', 'bad', 'bad', 'bad')
    assert.equal(reason.error.code, 'TOOLBOX_PTC_REPETITION')
    assert.match(reason.error.message, /已自动重试 3 次.*description 重复输出/)
    assert.deepEqual(retries.map(r => r.retry), [1, 2, 3])
    assert.ok(retries.every(r => r.maxRetries === 3 && r.retryId === retries[0].retryId))
    await fiber.dispose()
    console.log(mode, 'AgentLoop OK')
  } finally { await ctx.fiber.dispose() }
}

check('normal').then(() => check('always')).catch(error => { console.error(error); process.exitCode = 1 })
