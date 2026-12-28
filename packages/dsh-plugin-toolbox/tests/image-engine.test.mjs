import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { apply, Config } from '../src/image/index.js'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const bytes = Buffer.from(png, 'base64')
const dataUrl = `data:image/png;base64,${png}`
const image = { attachmentId: 'fixture', mediaType: 'image/png', width: 1, height: 1, bytes: bytes.length }
const cwd = resolve('fixture')
const answer = () => Response.json({ data: [{ b64_json: png }] })

function fixture(t, reply = answer) {
  const config = {
    providers: [{ id: 'demo', name: 'Demo', baseUrl: 'https://example.invalid/v1', apiKeyEnv: 'IMAGE_GEN_DEMO_API_KEY',
      apiFormat: 'openai-images', models: [{ id: 'one', name: 'A' }, { id: 'imagen', name: 'B' }] }],
    defaultSize: '1024x1536', defaultQuality: 'high', enabled: true, providerId: 'demo', modelId: 'one',
  }
  const abort = new AbortController()
  const exec = { agent: { session: { header: { cwd: resolve('old') } } }, parent: { token: {} }, signal: abort.signal }
  const writes = [], requests = [], routes = new Map(), disposers = []
  const policy = { mode: 'workspace-write', workspaceRoot: cwd }
  const ctx = {
    get: name => ctx[name],
    inject: (_deps, callback) => callback(ctx),
    effect: callback => disposers.push(callback()),
    tools: {
      include: source => { ctx.source = source; return () => { delete ctx.source } },
      getRegistration: name => ctx.source.get(name),
    },
    systemPrompt: { section: section => { ctx.prompt = section } },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    credentials: { resolve: async ref => { ctx.credential = ref; return { value: 'not-a-real-key' } } },
    attachments: {
      saveImage: async ({ name }) => ({ ...image, name }),
      readImage: async (ref, signal) => { signal.throwIfAborted(); return { ref, data: bytes } },
    },
    workingDirectory: { ensure: async () => cwd },
    sandboxPolicy: { resolve: request => { assert.equal(request.parent, exec.parent.token); return policy } },
    fs: {
      resolve: async (path, opts) => resolve(opts.cwd || cwd, path),
      processPath: target => target, contains: () => true,
      lstat: async path => path.endsWith('.png') ? { type: 'file' } : undefined,
      writeBytes: async (...args) => writes.push(args),
      readBytes: async () => bytes,
    },
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url: String(url), ...init, body: init.body && JSON.parse(init.body) })
    return reply(requests.length, init)
  })
  apply(ctx, Object.fromEntries(Object.keys(config).map(key => [key, { get: () => config[key] }])))
  const tool = ctx.source.get('image_generate')
  const run = (args = {}) => tool.execute({ prompt: ' test ', ...args }, exec)
  const dispose = () => { while (disposers.length) disposers.pop()() }
  t.after(dispose)
  return { ctx, config, provider: config.providers[0], tool, run, exec, abort, requests, writes, routes, policy, dispose }
}

test('volatile selection gates discovery, prompt, stale calls and disposal', async t => {
  const { ctx, config, run, requests, dispose, routes } = fixture(t)
  assert.deepEqual(Object.keys(Config({})).sort(), Object.keys(config).sort())
  assert.match(ctx.prompt.text({}), /image_generate/)
  config.enabled = false
  assert.deepEqual(ctx.source.getAll(), [])
  assert.equal(ctx.prompt.text({}), '')
  await assert.rejects(run(), /disabled/)
  config.enabled = true
  config.modelId = ''
  assert.equal(ctx.source.get('image_generate'), undefined)
  config.modelId = 'one'
  assert.equal(ctx.source.getAll().length, 1)
  dispose()
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(requests.length, 0)
  assert.equal(routes.size, 0)
})

test('OpenAI retry removes only response_format; saves with policy and renders reusable references', async t => {
  const { run, ctx, requests, tool, writes, policy } = fixture(t, n => n === 1
    ? Response.json({ error: { message: 'response_format unsupported' } }, { status: 400 }) : answer())
  const value = await run()
  assert.equal(ctx.credential, 'IMAGE_GEN_DEMO_API_KEY')
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, 'https://example.invalid/v1/images/generations')
  assert.equal(requests[0].redirect, 'error')
  assert.equal(requests[0].headers.authorization, 'Bearer not-a-real-key')
  assert.deepEqual(requests[0].body, { ...requests[1].body, response_format: 'b64_json' })
  assert.equal(requests[1].body.size, '1024x1536')
  assert.equal(writes[0][0], resolve(cwd, value.paths[0]))
  assert.deepEqual(writes[0][1], bytes)
  assert.deepEqual(writes[0][2], { kind: 'createIfAbsent' })
  assert.equal(writes[0][4], policy)
  const blocks = tool.output.render({}, value)
  assert.match(blocks[0].text, /Saved 1 image.*[\s\S]+Image references/)
  assert.deepEqual(blocks[1].attachment, value.images[0])
  await run({ referenceImages: value.images })
  assert.match(requests[2].url, /images\/edits$/)
  assert.deepEqual(requests[2].body.images, [{ image_url: dataUrl }])
})

test('xAI, Gemini, Imagen and Chat use their own formats, headers and actual image bytes', async t => {
  const responses = [
    { data: [{ url: dataUrl }] },
    { candidates: [{ content: { parts: [{ inlineData: { data: png } }] } }] },
    { predictions: [{ bytesBase64Encoded: png }] },
    { choices: [{ message: { images: [{ image_url: { url: dataUrl } }] } }] },
  ]
  const { provider, config, run, requests } = fixture(t, n => Response.json(responses[n - 1]))
  provider.apiFormat = 'xai-images'
  await run({ referenceImages: [image] })
  assert.equal(requests[0].body.image.url, dataUrl)
  assert.equal(requests[0].body.quality, 'medium')
  assert.equal(requests[0].body.aspect_ratio, '2:3')
  provider.apiFormat = 'gemini-image'
  provider.baseUrl = 'https://generativelanguage.googleapis.com/v1beta'
  await run({ referenceImages: [image] })
  assert.match(requests[1].url, /one:generateContent$/)
  assert.equal(requests[1].headers['x-goog-api-key'], 'not-a-real-key')
  assert.equal(requests[1].headers.authorization, undefined)
  assert.equal(requests[1].body.contents[0].parts[1].inline_data.data, png)
  config.modelId = 'imagen'
  await run()
  assert.match(requests[2].url, /imagen:predict$/)
  await assert.rejects(run({ referenceImages: [image] }), /Imagen/)
  provider.apiFormat = 'openai-chat-image'
  provider.baseUrl = 'http://127.0.0.1:8317/v1'
  await run({ referenceImages: [image] })
  assert.equal(requests[3].body.messages[0].content[1].image_url.url, dataUrl)
})

test('malformed references, request rejection, secret handling and read-only mode', async t => {
  const { run, provider, requests, ctx, policy, writes } = fixture(t, n => {
    if (n === 1) return Response.json({ error: 'not-a-real-key response_format' }, { status: 401 })
    throw new Error('not-a-real-key')
  })
  for (const referenceImages of [[], [image, image], Array(6).fill(image), ['path']]) {
    await assert.rejects(run({ referenceImages }), /reference|duplicate/)
  }
  policy.mode = 'read-only'
  await assert.rejects(run(), /permission/)
  policy.mode = 'workspace-write'
  provider.baseUrl = 'http://example.invalid'
  await assert.rejects(run(), /HTTPS/)
  provider.baseUrl = 'https://example.invalid'
  assert.equal(requests.length, 0)
  await assert.rejects(run(), /^Error: image_generate: provider error \(HTTP 401\)$/)
  await assert.rejects(run(), /^Error: image_generate: provider request failed$/)
  ctx.credentials.resolve = async () => { throw new Error('not-a-real-key') }
  await assert.rejects(run(), e => !String(e).includes('not-a-real-key'))
  assert.equal(requests.length, 2)
  assert.equal(writes.length, 0)
})

test('no fallback to a different authority, redirects, arbitrary data or linked output directories', async t => {
  const { run, requests, ctx, writes } = fixture(t, n => {
    if (n === 1) return Response.json({ data: [{ url: 'http://127.0.0.1/other' }] })
    if (n === 2) return Response.json({ data: [{ b64_json: 'YWJj' }] })
    if (n === 3) return Response.json({ data: [{ url: 'https://example.invalid/result' }] })
    return new Response(bytes)
  })
  await assert.rejects(run(), /download/)
  await assert.rejects(run(), /supported image/)
  ctx.fs.lstat = async () => ({ type: 'symlink' })
  await assert.rejects(run(), /unsafe output/)
  assert.equal(requests[3].headers, undefined)
  assert.equal(requests[3].redirect, 'error')
  assert.equal(writes.length, 0)
})

test('late responses cannot save an image after cancellation', async t => {
  const { run, writes, abort, requests } = fixture(t, () => { abort.abort(); return answer() })
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(writes.length, 0)
})

async function rpc(routes, method, payload, remoteAddress = '127.0.0.1', kind = 'owner') {
  const req = Readable.from([Buffer.from(JSON.stringify({ type: 'client-request', rpcId: '1', method, payload }))])
  req.method = 'POST'
  req.socket = { remoteAddress }
  req.headers = { 'content-type': 'application/json', host: 'localhost:10001', origin: 'http://localhost:10001' }
  const res = { once() {}, writeHead(code) { this.code = code; return this }, end(raw) { this.body = raw && JSON.parse(raw) } }
  const route = routes.get(`/image-gen/${method}`)
  assert.equal(route.auth, 'required')
  await route.handler(req, res, { principal: { kind } })
  return res
}

test('gallery replies use original Connection envelope, local owner and generated paths only', async t => {
  const { routes, run, ctx } = fixture(t)
  const { paths: [path] } = await run()
  const reply = { type: 'server-response', rpcId: '1', result: { ok: true, value: { mediaType: 'image/png', dataBase64: png } } }
  assert.deepEqual((await rpc(routes, 'image', image)).body, reply)
  assert.deepEqual((await rpc(routes, 'file', { path, cwd })).body, reply)
  const old = 'generate\\image\\image-2026-01-02T03-04-05-000Z-a1b2c3-0.png'
  assert.equal((await rpc(routes, 'file', { path: old, cwd })).body.result.ok, false)
  ctx.workspaceRegistry = { list: () => [{ getSessionHeaders: () => [{ cwd }] }] }
  assert.deepEqual((await rpc(routes, 'file', { path: old, cwd })).body, reply)
  assert.equal((await rpc(routes, 'image', image, '192.0.2.1')).code, 403)
  assert.equal((await rpc(routes, 'image', image, '127.0.0.1', 'remote')).code, 403)
  for (const input of [{ path, cwd: resolve('other') }, { path: '../' + path, cwd }, { path: 'generate/image/private.png', cwd }]) {
    assert.equal((await rpc(routes, 'file', input)).body.result.ok, false)
  }
  ctx.fs.lstat = async () => ({ type: 'symlink' })
  assert.equal((await rpc(routes, 'file', { path, cwd })).body.result.ok, false)
})
