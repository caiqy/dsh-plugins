// Optional offline integration: run with DSH's ASAR-aware Node, never the active profile.
const load = name => require(require.resolve('@deepseek-ai/' + name, { paths: [process.env.DSH_INSTALL_DIR] }))

async function check() {
  const assert = require('node:assert/strict')
  const { Context } = load('cordis')
  const { LlmRuntime, BlockAssembler, AssistantStreamAccumulator, markAgentLoopRequest } = load('dsh-llm')
  const { SystemPrompt } = load('dsh-system-prompt')
  const { agentEvents } = load('dsh-agent')
  const plugin = require('../lib/index.js')
  for (const policy of ['normal', 'always']) {
    const ctx = new Context()
    ctx.provide('profileContext', { installAnchor: require('node:path').join(process.env.DSH_INSTALL_DIR, 'package.json') })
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
    const agent = { session: { id: 'demo', append: () => assert.fail('unexpected host retry') } }
    const events = agentEvents(ctx, agent)
    const pos = { turn: 1, step: 1, signal: new AbortController().signal }
    async function attempt() {
      const config = await events.waterfall('agent/request', pos, async () => ({ provider: 'local', model: 'mock' }))
      const prepared = await ctx.llm.prepareCall(config, pos.signal)
      const req = markAgentLoopRequest(Object.freeze({ ...prepared.config, messages: [], tools: [{name: 'run_code', parameters: {}, description: 'mock'}], sessionId: 'demo', signal: pos.signal }))
      if (auxiliary) {
        const helper = await ctx.llm.prepareCall(config, pos.signal)
        const clone = Object.freeze({ ...req })
        assert.deepEqual((await Array.fromAsync(helper.stream(clone))).map(c => c.type), ['block-start', 'tool-call-delta'])
        auxiliary = false
      }
      const assembler = new BlockAssembler(), acc = new AssistantStreamAccumulator()
      for await (const chunk of prepared.stream(req)) assembler.push(acc.push({ time: Date.now(), chunk }).chunk)
      assert.equal(assembler.finish.kind, 'error')
      return events.waterfall('agent/request-error', { ...pos, provider: 'local', failure: assembler.finish.failure, retryPolicy: { ...prepared.retryPolicy, mode: policy } }, async () => undefined)
    }
    assert.deepEqual(await attempt(), {kind:'retry'})
    await assert.rejects(attempt(), /PTC 防护/)
    assert.equal(closed, 3)
    await fiber.dispose()
    assert.equal(await prompt(true), undefined)
    await ctx.fiber.dispose()
    console.log(policy, 'OK')
  }
}

check().catch(error => { console.error(error); process.exitCode = 1 })
