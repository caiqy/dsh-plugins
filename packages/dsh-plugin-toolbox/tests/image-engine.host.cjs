// Run with the installed Desktop Electron in Node mode. No profile or network.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const load = name => require(require.resolve('@deepseek-ai/' + name, { paths: [process.env.DSH_INSTALL_DIR] }))
const plugin = require(process.argv.includes('--source') ? '../src/image/index.js' : '../lib/image/index.js')
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

async function check() {
  const { Context } = load('cordis')
  const { ToolsService, validateJsonSchemaValue, projectToolSchema } = load('dsh-tools')
  const ctx = new Context()
  const root = await fs.mkdtemp(join(tmpdir(), 'toolbox-image-'))
  const originalFetch = globalThis.fetch
  try {
    ctx.provide('sessionProjections', { register: async def => ({ stateOf: () => def.init() }) })
    await ctx.plugin(load('dsh-system-prompt').SystemPrompt)
    await ctx.plugin(ToolsService)
    const native = await ctx.plugin(load('dsh-tool-registry-native'))
    await ctx.plugin(load('dsh-fs-local').LocalFileSystem, { cwd: root })
    await ctx.plugin(load('dsh-attachment-local').LocalAttachmentStore, { dshHome: root })
    const apiKeyEnv = 'IMAGE_GEN_DEMO_API_KEY'
    ctx.provide('credentials', { resolve: async ref => { assert.equal(ref, apiKeyEnv); return { value: 'opaque' } } })
    const routes = new Map()
    ctx.provide('connection', {})
    ctx.provide('webServer', { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } })
    const options = {
      providers: [{ id: 'demo', name: 'demo', apiKeyEnv, baseUrl: 'https://example.invalid/v1', models: [{ id: 'one', name: 'one' }] }],
      providerId: 'demo', modelId: 'one',
    }
    const fiber = await ctx.plugin(plugin, options)
    const tool = ctx.tools.get('image_generate')
    assert.ok(tool)
    assert.deepEqual(projectToolSchema(tool, false).parameters.required, ['prompt'])
    assert.equal(routes.get('/image-gen/file').auth, 'required')
    assert.equal(routes.get('/image-gen/image').auth, 'required')
    const exec = { agent: { session: { id: 'test', header: { cwd: root } } }, signal: new AbortController().signal }
    const call = async args => {
      const { results } = await ctx.tools.execute({ ...exec, calls: [
        { type: 'tool-call', name: tool.name, id: 'image', arguments: JSON.stringify(args) },
      ] })
      const { result } = results[0]
      assert.equal(result.isError, false, JSON.stringify(result))
      assert.deepEqual(validateJsonSchemaValue(tool.output.schema, result.value, ''), [])
      assert.equal(result.content[1].type, 'image')
      assert.deepEqual(result.content[1].attachment, result.value.images[0])
      return result.value
    }
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) })
      return Response.json({ data: [{ b64_json: png }] })
    }
    const result = await call({ prompt: 'test', size: '1232x832' })
    assert.equal(calls[0].body.size, '1232x832')
    assert.equal(result.sizeRequest, '1232x832')
    assert.equal((await fs.readFile(join(root, result.paths[0]))).toString('base64'), png)
    await call({ prompt: 'edit', referenceImages: result.images })
    assert.deepEqual(calls.map(row => row.url), ['https://example.invalid/v1/images/generations', 'https://example.invalid/v1/images/edits'])
    const stored = await ctx.attachments.readImage(result.images[0])
    assert.equal(calls[1].body.images[0].image_url, `data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`)
    const { serverResponseSchema } = load('dsh-client-connection')
    for (const [method, payload] of [['image', result.images[0]], ['file', { path: result.paths[0], cwd: root }]]) {
      const req = require('node:stream').Readable.from([
        Buffer.from(JSON.stringify({ type: 'client-request', rpcId: '1', method, payload })),
      ])
      req.socket = { remoteAddress: '::1' }
      req.method = 'POST'
      req.headers = { host: '[::1]', 'content-type': 'application/json' }
      const res = { once() {}, writeHead(status) { this.status = status; return this }, end(raw) { this.raw = raw } }
      await routes.get(`/image-gen/${method}`).handler(req, res, { principal: { kind: 'owner' } })
      assert.equal(res.status, 200)
      const envelope = serverResponseSchema.parse(JSON.parse(res.raw))
      assert.equal(envelope.result.ok, true)
      assert.equal(envelope.result.value.dataBase64, method === 'file' ? png : Buffer.from(stored.data).toString('base64'))
    }
    await fiber.dispose()
    assert.equal(routes.size, 0)
    assert.equal(ctx.tools.get(tool.name), undefined)
    await assert.rejects(tool.execute({ prompt: 'stale' }, exec), { name: 'AbortError' })
    await native.dispose()
    const { PtcToolRegistry, renderToolsSdk } = load('dsh-tool-registry-ptc')
    const ptc = new PtcToolRegistry(ctx, { name: 'run_code', runtime: {
      language: 'typescript', resolve() { assert.fail('the offline fixture never executes a program') },
    } })
    ctx.tools.setRoot(ptc)
    const sdk = () => renderToolsSdk(ptc.bindings().map(binding => ({
      ...projectToolSchema(binding, false), output: binding.output.schema,
    })))
    let enabled = false
    let apiFormat = 'openai-images'
    const dynamic = await ctx.plugin({
      inject: plugin.inject,
      apply: child => plugin.apply(child, {
        ...plugin.Config(options), enabled: { get: () => enabled },
        providers: { get: () => [{ ...options.providers[0], apiFormat }] },
      }),
    })
    const guidance = async () => (await ctx.systemPrompt.assemble()).sections.find(s => s.name === 'tool:image-gen')?.text
    assert.doesNotMatch(sdk(), /image_generate/)
    assert.equal(await guidance(), '')
    enabled = true
    assert.match(sdk(), /image_generate:/)
    assert.match(sdk(), /size\?: string/)
    assert.match(sdk(), /3840x2160/)
    apiFormat = 'xai-images'
    assert.match(sdk(), /xAI examples/)
    assert.doesNotMatch(sdk(), /3840x2160/)
    assert.match(await guidance(), /image_generate/)
    enabled = false
    assert.doesNotMatch(sdk(), /image_generate/)
    assert.equal(await guidance(), '')
    await dynamic.dispose()
    console.log('image_generate: native calls, local filesystem, attachments, edit, PTC bindings and disposal OK')
  } finally {
    globalThis.fetch = originalFetch
    await ctx.fiber.dispose()
    await fs.rm(root, { recursive: true, force: true })
  }
}

check().catch(error => { console.error(error); process.exitCode = 1 })
