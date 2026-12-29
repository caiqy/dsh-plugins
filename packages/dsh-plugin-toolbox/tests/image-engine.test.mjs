import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { apply, Config } from '../src/image/index.js'
import { imageProfile, resolveSize } from '../src/image/options.js'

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
  assert.equal(requests[0].body.response_format, 'b64_json')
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
  await assert.rejects(run(), /ratios/) // legacy 2:3 is not an Imagen ratio
  config.defaultSize = '1024x1024'
  await run()
  assert.match(requests[2].url, /imagen:predict$/)
  await assert.rejects(run({ referenceImages: [image] }), /Imagen/)
  provider.apiFormat = 'openai-chat-image'
  provider.baseUrl = 'http://127.0.0.1:8317/v1'
  await run({ referenceImages: [image] })
  assert.equal(requests[3].body.messages[0].content[1].image_url.url, dataUrl)
})

function choose(f, format, id) {
  f.provider.apiFormat = format
  f.provider.models = [{ id, name: 'ignored' }]
  f.config.modelId = id
}

test('GPT Image omits response_format on the first generation and edit, direct or via a gateway', async t => {
  const f = fixture(t)
  for (const [baseUrl, model, size] of [
    [f.provider.baseUrl, 'gpt-image-2.6-sunburst', '1920x1080'],
    [f.provider.baseUrl, 'openai/CHATGPT-IMAGE-LATEST-2026-04-21', '1024x1024'],
    ['https://api.openai.com/v1', 'chatgpt-image-latest', '1024x1024'],
    ['https://api.openai.com/v1', 'openai/gpt-image-2-2026-04-21', '2560x1440'],
  ]) {
    f.provider.baseUrl = baseUrl
    choose(f, 'openai-images', model)
    const body = { model, prompt: 'test', n: 1, size, quality: 'high' }
    const start = f.requests.length
    await f.run({ size, referenceImages: [image] })
    await f.run({ size })
    assert.equal(f.requests.length, start + 2)
    assert.equal(f.requests[start].url, `${baseUrl}/images/edits`)
    assert.deepEqual(f.requests[start].body, { ...body, images: [{ image_url: dataUrl }] })
    assert.equal(f.requests[start + 1].url, `${baseUrl}/images/generations`)
    assert.deepEqual(f.requests[start + 1].body, body)
  }
})

for (const status of [400, 422]) {
  test(`GPT Image does not retry an omitted response_format on HTTP ${status}`, async t => {
    const f = fixture(t, () => Response.json({ error: { message: 'Unknown parameter: response_format' } }, { status }))
    choose(f, 'openai-images', 'gpt-image-2.6-sunburst')
    await assert.rejects(f.run({ referenceImages: [image] }), { message: `image_generate: provider error (HTTP ${status})` })
    assert.equal(f.requests.length, 1)
    assert.equal('response_format' in f.requests[0].body, false)
    assert.equal(f.writes.length, 0)
  })
}

test('custom sizes are suggestions, not a schema enum; snapshots and gateways keep their own limits', async t => {
  const f = fixture(t)
  const { tool, run, requests, provider, config } = f
  const size = () => tool.parameters.properties.size
  assert.equal(size().type, 'string')
  assert.equal(size().enum, undefined)
  choose(f, 'openai-images', 'gpt-image-1.5')
  assert.doesNotMatch(size().description, /3840/)
  await run({ size: ' 1216 × 832 ' })
  assert.equal(requests[0].body.size, '1216x832')
  assert.equal('response_format' in requests[0].body, false)
  choose(f, 'openai-images', 'openai/gpt-image-2-2026-04-21')
  assert.match(size().description, /3840x2160/)
  config.defaultSize = '4096x4096'
  await run({ referenceImages: [image] })
  assert.equal(requests[1].body.size, '4096x4096')
  assert.equal('response_format' in requests[1].body, false)
  await run({ size: 'auto', quality: 'auto' })
  assert.equal('size' in requests[2].body, false)
  assert.equal('quality' in requests[2].body, false)
  provider.baseUrl = 'https://api.openai.com/v1'
  choose(f, 'openai-images', 'gpt-image-2.6-flare')
  assert.ok(tool.parameters.properties.quality.enum.includes('xhigh'))
  await assert.rejects(run(), /multiples/)
  for (const value of ['1600x901', '3840x1024', '768x768', '3072x3072']) {
    await assert.rejects(run({ size: value }), /multiples/)
  }
  const result = await run({ size: '3840X2160', quality: 'xhigh' })
  assert.deepEqual(requests[3].body, { model: config.modelId, prompt: 'test', n: 1, size: '3840x2160', quality: 'xhigh' })
  assert.equal(result.sizeRequest, '3840x2160')
  assert.equal(result.images[0].width, 1) // requested is not measured output
  choose(f, 'openai-images', 'dall-e-3')
  assert.match(size().description, /1792x1024/)
  await assert.rejects(run({ quality: 'max' }), /quality/)
  assert.equal(requests.length, 4)
})

test('invalid dimensions and defaults fail before secrets, attachments or transport', async t => {
  const { run, config, requests, ctx } = fixture(t)
  ctx.attachments.readImage = () => assert.fail('no attachment expected')
  for (const size of [null, false, 42, [], {}, '', '4K', '-1x1', '0x1', '1x0', '1.2x3', '1024x1024\nextra', '123456x7']) {
    await assert.rejects(run({ size, referenceImages: [image] }), /WIDTHxHEIGHT/)
  }
  config.defaultSize = 'invalid'
  await assert.rejects(run(), /WIDTHxHEIGHT/)
  assert.equal(requests.length, 0)
  assert.equal(ctx.credential, undefined)
  await run({ size: 'auto' })
  assert.equal(requests.length, 1)
})

test('Gemini tiers track live selection, keep edits and omit config for auto', async t => {
  const f = fixture(t, () => Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png } }] } }] }))
  const { run, requests, tool } = f
  choose(f, 'gemini-image', 'models/gemini-3-pro-image-preview')
  assert.match(tool.parameters.properties.size.description, /4K/)
  const result = await run({ size: '3840x2160', referenceImages: [image] })
  assert.equal(result.sizeRequest, '3840x2160 → 16:9 / 4K')
  assert.match(tool.output.render({}, result)[0].text, /16:9 \/ 4K/)
  const config = i => requests[i].body.generationConfig.imageConfig
  assert.deepEqual(config(0), { aspectRatio: '16:9', imageSize: '4K' })
  assert.ok(requests[0].body.contents[0].parts[1].inline_data)
  await run({ size: '1080x1920' })
  assert.deepEqual(config(1), { aspectRatio: '9:16', imageSize: '2K' })
  await run({ size: 'auto' })
  assert.equal(config(2), undefined)
  await assert.rejects(run({ size: '3000x1000' }), /ratios/)
  choose(f, 'gemini-image', 'gemini-3.1-flash-image-preview')
  await run({ size: '4000x1000' })
  assert.deepEqual(config(3), { aspectRatio: '4:1', imageSize: '2K' })
  choose(f, 'gemini-image', 'gemini-2.5-flash-image')
  assert.doesNotMatch(tool.parameters.properties.size.description, /4K/)
  await assert.rejects(run({ size: '3840x2160' }), /1K/)
  await run({ size: '1376x768' })
  assert.deepEqual(config(4), { aspectRatio: '16:9' })
  assert.equal(requests.length, 5)
})

test('Imagen uses its own output grid and does not promote Fast to 2K', async t => {
  const f = fixture(t, () => Response.json({ predictions: [{ bytesBase64Encoded: png }] }))
  choose(f, 'gemini-image', 'imagen-4.0-ultra-generate-001')
  await f.run({ size: '2816x1536' })
  assert.deepEqual(f.requests[0].body.parameters, { sampleCount: 1, aspectRatio: '16:9', sampleImageSize: '2K' })
  choose(f, 'gemini-image', 'imagen-4.0-fast-generate-001')
  await assert.rejects(f.run({ size: '2048x2048' }), /1K/)
  await f.run({ size: '896x1280' })
  assert.deepEqual(f.requests[1].body.parameters, { sampleCount: 1, aspectRatio: '3:4' })
})

test('xAI rejects unsupported tiers and shapes; Chat uses only a prompt hint', async t => {
  const f = fixture(t)
  choose(f, 'xai-images', 'grok-imagine-image-2.0')
  await assert.rejects(f.run({ size: '3840x2160' }), /2K/)
  await assert.rejects(f.run({ size: '1600x400' }), /ratios/)
  await f.run({ size: '2560x1440', referenceImages: [image] })
  assert.equal(f.requests[0].body.aspect_ratio, '16:9')
  assert.equal(f.requests[0].body.resolution, '2k')
  await f.run({ size: 'auto' })
  assert.equal('aspect_ratio' in f.requests[1].body, false)
  assert.equal('resolution' in f.requests[1].body, false)
  choose(f, 'openai-chat-image', 'custom')
  const result = await f.run({ size: '1234x567', referenceImages: [image] })
  assert.match(result.sizeRequest, /prompt hint/)
  assert.match(f.requests[2].body.messages[0].content[0].text, /1234x567/)
  assert.equal('size' in f.requests[2].body, false)
  await f.run({ size: 'auto' })
  assert.equal(f.requests[3].body.messages[0].content, 'test')
})

test('all suggested sizes pass the same checks as custom inputs', () => {
  const cases = {
    'openai-images': ['gpt-image-1', 'gpt-image-2', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'dall-e-2', 'dall-e-3', 'other'],
    'openai-chat-image': ['custom'], 'xai-images': ['grok-imagine-image-2.0'],
    'gemini-image': ['gemini-2.5-flash-image', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image',
      'gemini-3-pro-image', 'gemini-nano-banana-2.1', 'gemini-nano-banana-3', 'imagen-4.0-generate-001', 'imagen-4.0-fast-generate-001'],
  }
  for (const [format, ids] of Object.entries(cases)) {
    for (const id of ids) {
      const profile = imageProfile(format, id, 'https://api.openai.com/v1')
      for (const size of profile.examples) assert.equal(resolveSize(profile, size).size, size, `${id}: ${size}`)
    }
  }
})

test('Nano Banana 3 custom dimensions exclude aspectRatio; tier-only models select the matching area', async t => {
  const f = fixture(t, () => Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png } }] } }] }))
  const submit = async (id, size) => {
    choose(f, 'gemini-image', id)
    await f.run({ size })
    return f.requests.at(-1).body.generationConfig.imageConfig
  }
  assert.deepEqual(await submit('gemini-nano-banana-3', '1570x913'), { imageSize: '1570x913' })
  assert.deepEqual(await submit('gemini-nano-banana-3', '3840x2160'), { imageSize: '4K', aspectRatio: '16:9' })
  await assert.rejects(f.run({ size: '256x256' }), /262144/)
  await assert.rejects(f.run({ size: '8192x8192' }), /4K/)
  assert.deepEqual(await submit('gemini-nano-banana-2.1', '8192x2048'), { imageSize: '4K', aspectRatio: '4:1' })
  assert.deepEqual(await submit('gemini-3.1-flash-image', '512x512'), { imageSize: '512', aspectRatio: '1:1' })
  assert.deepEqual(await submit('gemini-3.1-flash-lite-image', '512x512'), { imageSize: '512', aspectRatio: '1:1' })
  await assert.rejects(f.run({ size: '1920x1080' }), /1K/)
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
