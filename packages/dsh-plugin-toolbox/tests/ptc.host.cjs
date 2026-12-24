// Optional offline integration: run with DSH's ASAR-aware Node, never the active profile.
const load = name => require(require.resolve('@deepseek-ai/' + name, { paths: [process.env.DSH_INSTALL_DIR] }))

async function check() {
  const assert = require('node:assert/strict')
  const { Context } = load('cordis')
  const { LlmRuntime, LlmError, BlockAssembler, AssistantStreamAccumulator, markAgentLoopRequest } = load('dsh-llm')
  const { SystemPrompt, renderContextSections } = load('dsh-system-prompt')
  const { agentEvents } = load('dsh-agent')
  const plugin = require('../lib/index.js')
  for (const policy of ['normal', 'always']) {
    const ctx = new Context()
    ctx.provide('profileContext', { installAnchor: require('node:path').join(process.env.DSH_INSTALL_DIR, 'package.json') })
    ctx.provide('agents', {})
    ctx.provide('sessionProjections', { register: async def => ({ stateOf: () => def.init() }) })
    ctx.provide('tools', { get: (name, scope) => scope?.ptc && name === 'run_code' })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(load('dsh-llm-retry'))
    const fiber = await ctx.plugin(plugin, { ptcGuard: 'retry', ptcPrompt: true })
    const prompt = async ptc => (await ctx.systemPrompt.assemble({ scope: { ptc } })).sections.find(x => x.name === 'toolbox:ptc-description')?.text
    assert.match(await prompt(true), /Close the string/)
    assert.equal(await prompt(false), '')
    let closed = 0, auxiliary = true
    ctx.llm.registerAdapter(['local'], {
      providerInfo: id => ({ id, name: id }),
      providerRetryPolicy: () => undefined,
      prepareCall: async (provider, id) => ({ model: { provider, id, name: id },
        async *stream() {
          try {
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id: '', argumentsDelta: '{"description":"' + 'abcdefgh'.repeat(6) }
            if (!auxiliary) assert.fail('must close upstream')
          } finally { closed++ }
        }
      })
    })
    const log = []
    const agent = { session: { id: 'demo', append: (type, data) => log.push({ type, data }) } }
    const events = agentEvents(ctx, agent)
    const pos = { turn: 1, step: 1, signal: new AbortController().signal }
    // Verify that the real host recovery listener is active, not skipped for missing services.
    const retryPolicy = { mode: policy, retryableCodes: ['NETWORK'], maxRetries: 1, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 }
    const network = await events.waterfall('agent/request-error', {
      ...pos, provider: 'local', failure: { code: 'NETWORK', message: 'offline probe' }, retryPolicy,
    }, async () => undefined)
    assert.deepEqual(network, { kind: 'retry' })
    assert.deepEqual(log.map(e => e.type), ['llm/retry', 'llm/retry-started'])
    log.length = 0
    const context = { signal: pos.signal, session: agent.session, scope: agent }
    const assembly = await ctx.systemPrompt.assemble(context)
    const hint = () => renderContextSections(ctx.systemPrompt.refreshContext(assembly, context)).find(c => c.name === 'toolbox:ptc-recovery')?.text
    async function attempt() {
      const config = await events.waterfall('agent/request', pos, async () => ({ provider: 'local', model: 'mock' }))
      const prepared = await ctx.llm.prepareCall(config, pos.signal)
      const retry = log.length / 2
      if (retry) assert.match(hint(), new RegExp(`attempt ${retry}.*description repeated a phrase`))
      else assert.equal(hint(), undefined)
      const req = markAgentLoopRequest(Object.freeze({ ...prepared.config, messages: [], tools: [{name: 'run_code', parameters: {}, description: 'mock'}], sessionId: 'demo', signal: pos.signal }))
      if (auxiliary) {
        const helper = await ctx.llm.prepareCall(config, pos.signal)
        const clone = Object.freeze({ ...req })
        assert.deepEqual((await Array.fromAsync(helper.stream(clone))).map(c => c.type), ['block-start', 'tool-call-delta'])
        auxiliary = false
      }
      const assembler = new BlockAssembler(), acc = new AssistantStreamAccumulator()
      for await (const chunk of prepared.stream(req)) assembler.push(acc.push({ time: Date.now(), chunk }).chunk)
      assert.equal(hint(), undefined)
      assert.equal(assembler.finish.kind, 'error')
      return events.waterfall('agent/request-error', { ...pos, provider: 'local', failure: assembler.finish.failure, retryPolicy }, async () => undefined)
    }
    for (let i = 1; i <= 3; i++) {
      assert.deepEqual(await attempt(), { kind: 'retry' })
      assert.deepEqual(log.slice(-2).map(e => e.type), ['llm/retry', 'llm/retry-started'])
      assert.equal(log.at(-2).data.maxRetries, 3)
      assert.equal(log.at(-1).data.retry, i)
      assert.equal(log.at(-1).data.retryId, log[0].data.retryId)
    }
    await assert.rejects(attempt(), error => {
      assert.ok(error instanceof LlmError)
      assert.equal(error.failure.code, 'TOOLBOX_PTC_REPETITION')
      assert.match(error.failure.message, /已自动重试 3 次.*description 重复输出/)
      return true
    })
    assert.equal(log.length, 6)
    assert.equal(closed, 5)
    await fiber.dispose()
    assert.equal(await prompt(true), undefined)
    await ctx.fiber.dispose()
    console.log(policy, 'OK')
  }
}

check().catch(error => { console.error(error); process.exitCode = 1 })
