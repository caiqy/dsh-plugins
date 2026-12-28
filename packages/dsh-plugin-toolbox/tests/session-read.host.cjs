// Run with the installed Desktop Electron in Node mode. Uses only a temporary session store.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const load = name => require(require.resolve('@deepseek-ai/' + name, { paths: [process.env.DSH_INSTALL_DIR] }))

async function check() {
  const { Context } = load('cordis')
  const { ToolsService, validateJsonSchemaValue, projectToolSchema } = load('dsh-tools')
  const { buildSessionHeader } = load('dsh-session')
  const { createUserMessage } = load('dsh-llm')
  const plugin = require('../lib/index.js')
  const ctx = new Context()
  const root = await fs.mkdtemp(join(tmpdir(), 'toolbox-read-'))
  try {
    ctx.provide('sessionProjections', { register: async def => ({ stateOf: () => def.init() }) })
    await ctx.plugin(load('dsh-system-prompt').SystemPrompt)
    await ctx.plugin(ToolsService)
    const native = await ctx.plugin(load('dsh-tool-registry-native'))
    await ctx.plugin(load('dsh-session-persistence-jsonl'), { root })
    await ctx.plugin(load('dsh-session-store').SessionStore)
    const sessionId = 'session-' + require('node:crypto').randomUUID()
    const header = buildSessionHeader(sessionId, { cwd: root })
    const writer = await ctx.sessionPersistence.create(header)
    try {
      const data = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
      await writer.append([{ seq: 0, time: Date.now(), type: 'user/message', data, surfaceOp: 'append' }])
    } finally { await writer.close() }
    const space = { id: 'ws', getSessionHeaders: () => [header] }
    ctx.provide('workspaceRegistry', { resolveBySession: id => id === sessionId ? space : undefined, archivedSessionIds: [sessionId] })
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
    const fiber = await ctx.plugin(plugin, { sessionRead: true })
    const tool = ctx.tools.get('session_read')
    assert.ok(tool)
    const schema = projectToolSchema(tool, false)
    assert.deepEqual(schema.parameters.required, ['sessionId'])
    const exec = { agent: { session: { id: 'caller', header: { cwd: process.cwd() } } }, signal: new AbortController().signal }
    const { results } = await ctx.tools.execute({ ...exec, calls: [
      { type: 'tool-call', name: 'session_read', id: 'test', arguments: JSON.stringify({ sessionId }) },
    ] })
    assert.equal(results[0].result.isError, false, JSON.stringify(results))
    const result = results[0].result.value
    assert.deepEqual(JSON.parse(results[0].result.content[0].text), result)
    assert.deepEqual(validateJsonSchemaValue(tool.output.schema, result, ''), [])
    assert.equal(result.archived, true)
    assert.equal(result.entries[0].text, 'hello')
    await fiber.dispose()
    assert.equal(ctx.tools.get('session_read'), undefined)
    await assert.rejects(tool.execute({ sessionId }, exec), /not accessible/)
    await native.dispose()
    const { PtcToolRegistry, renderToolsSdk } = load('dsh-tool-registry-ptc')
    const ptc = new PtcToolRegistry(ctx, { name: 'run_code' })
    ctx.tools.setRoot(ptc)
    const sdk = () => renderToolsSdk(ptc.bindings().map(binding => ({
      ...projectToolSchema(binding, false), output: binding.output.schema,
    })))
    const baseline = sdk()
    let enabled = false
    const binding = await ctx.plugin(child => plugin.apply(child, {
      ...plugin.Config({}), sessionRead: { get: () => enabled },
    }))
    assert.equal(sdk(), baseline)
    enabled = true
    assert.match(sdk(), /session_read:/)
    assert.match(sdk(), /sessionId: string/)
    console.log('PTC SDK extra characters:', sdk().length - baseline.length)
    enabled = false
    assert.equal(sdk(), baseline)
    await binding.dispose()
    console.log('session_read: native dispatch, JSONL, PTC bindings, output and disposal OK')
  } finally {
    await ctx.fiber.dispose()
    await fs.rm(root, { recursive: true, force: true })
  }
}

check().catch(error => { console.error(error); process.exitCode = 1 })
