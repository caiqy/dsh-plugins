import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ImageSettings, installImageView } from '../lib/image/client.js'
import { imageResult, loadPreview } from '../lib/image/client-view.js'
import {
  allocateProvider, blankProvider, catalogPatch, describeKeys, persistImageSettings, prepareProvider,
} from '../lib/image/client-model.js'

const draft = { ...blankProvider(), name: ' Test Studio ', baseUrl: 'https://example.test/v1', models: [{ id: ' a::b ', name: '' }] }
const row = prepareProvider(draft, [])
const value = { providers: [row], providerId: row.id, modelId: row.models[0].id,
  enabled: true, defaultSize: '1024x1024', defaultQuality: 'auto' }

test('image-gen provider IDs, overrides and model validation survive the move', () => {
  assert.deepEqual(row, {
    id: 'test-studio', name: 'Test Studio', baseUrl: 'https://example.test/v1', apiFormat: 'openai-images',
    apiKeyEnv: 'IMAGE_GEN_TEST_STUDIO_API_KEY', models: [{ id: 'a::b', name: 'a::b' }],
  })
  assert.equal(prepareProvider(draft, [row]).id, 'test-studio-2')
  assert.equal(prepareProvider({ ...draft, name: '工作室' }, []).id, 'provider')
  const legacy = { ...row, name: 'Renamed', apiFormat: 'gemini-image', apiKeyEnv: 'IMAGE_GEN_CUSTOM_API_KEY' }
  assert.deepEqual(prepareProvider(legacy, [row]), legacy)
  assert.equal(prepareProvider({ ...row, apiKeyEnv: 'UNRELATED_KEY' }, []), 'keyRef')
  assert.equal(prepareProvider({ ...draft, baseUrl: 'http://example.test' }, []), 'url')
  for (const baseUrl of ['http://127.0.0.1/v1', 'http://localhost:1234', 'http://[::1]']) {
    assert.equal(prepareProvider({ ...draft, baseUrl }, []).baseUrl, baseUrl)
  }
  assert.equal(prepareProvider({ ...draft, models: [] }, []), 'model')
  assert.equal(prepareProvider({ ...draft, models: [...draft.models, ...row.models] }, []), 'duplicate')
  for (const baseUrl of ['file:///x', 'https://user:pass@example.test/v1', 'https://example.test/v1?key=x']) {
    assert.equal(prepareProvider({ ...draft, baseUrl }, []), 'url')
  }
})

test('re-adding a Chinese-named provider avoids all prior keys, including removed providers', async () => {
  const first = prepareProvider({ ...draft, name: '工作室' }, [])
  const reserved = { ...first, id: 'provider-2', apiKeyEnv: 'IMAGE_GEN_PROVIDER_2_API_KEY' }
  const next = await allocateProvider(first, [reserved], { describe: async refs => ({
    ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: ref === first.apiKeyEnv, writable: true }])),
  }) })
  assert.equal(next.apiKeyEnv, 'IMAGE_GEN_PROVIDER_3_API_KEY')
  await assert.rejects(allocateProvider(first, [], { describe: async () => ({ ok: false }) }))
})

test('catalog changes clear invalid active selections in the same write, never switching providers', () => {
  assert.deepEqual(catalogPatch(value, row.id, row), { providers: [row] })
  assert.deepEqual(catalogPatch(value, row.id), { providers: [], providerId: '', modelId: '' })
  const changed = { ...row, models: [{ id: 'different', name: 'Alt' }] }
  assert.deepEqual(catalogPatch(value, row.id, changed), { providers: [changed], providerId: '', modelId: '' })
  assert.equal(value.providers[0], row)
})

test('revision fence, refusal and absent accepted target all block credential writes', async () => {
  const writes = [], keys = []
  const snapshot = { status: 'ready', revision: 1, writable: true, value: { providers: [] } }
  let accepted = false
  const form = { getSnapshot: () => snapshot, mutate: async (ops, revision) => {
    writes.push({ ops, revision })
    return accepted
  } }
  const secret = { ref: row.apiKeyEnv, value: ' test-only ', credentials: { set: async (...args) => { keys.push(args); return { ok: false } } } }
  const patch = { providers: [row] }
  assert.equal(await persistImageSettings(form, 0, patch, secret), 'conflict')
  assert.equal(writes.length, 0)
  assert.equal(await persistImageSettings(form, 1, patch, secret), 'failed')
  accepted = true
  assert.equal(await persistImageSettings(form, 1, patch, secret), 'conflict')
  snapshot.value = value
  assert.equal(await persistImageSettings(form, 1, patch, { ...secret, value: ' ' }), 'saved')
  assert.equal(keys.length, 0)
  assert.equal(await persistImageSettings(form, 1, patch, secret), 'keyFailed')
  assert.deepEqual(keys, [[row.apiKeyEnv, 'test-only']])
  for (const write of writes) {
    assert.deepEqual(write, { ops: [{ op: 'set', path: ['providers'], value: [row] }], revision: 1 })
  }
})

test('credential reads deduplicate, skip invalid names and honor 0.4 batch limits', async () => {
  const batches = []
  const refs = Array.from({ length: 65 }, (_, i) => 'IMAGE_GEN_' + i + '_API_KEY')
  const keys = await describeKeys({ describe: async names => {
    batches.push(names.length)
    return { ok: true, value: Object.fromEntries(names.map(ref => [ref, { configured: true }])) }
  } }, [...refs, ...refs, 'no spaces'])
  assert.deepEqual(batches, [64, 1])
  assert.equal(Object.keys(keys).length, 65)
})

test('image settings read one host form and provide English and Chinese read-only states', () => {
  const ctx = { get(name) {
    if (name === 'remote') return { credentials: {} }
    assert.equal(name, 'configForms')
    return { get(id) {
      assert.equal(id, 'image-gen')
      return { getSnapshot: () => ({ value, revision: 0, writable: false, status: 'ready' }) }
    } }
  } }
  for (const zh of [true, false]) {
    const html = renderToStaticMarkup(createElement(ImageSettings, { ctx, zh }))
    assert.match(html, zh ? /添加供应商/ : /Add provider/)
    assert.match(html, zh ? /当前模型/ : /Active model/)
    assert.match(html, zh ? /只读/ : /read-only/)
    assert.ok(html.includes('Test Studio / a::b'))
    assert.match(html, /<select disabled/)
  }
})

test('gallery prefers authorized attachments and does not retry rejected access via RPC', async () => {
  const attachment = { attachmentId: 'opaque' }
  const text = { type: 'text', text: '- generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png' }
  const result = imageResult([text, { type: 'image', attachment }])
  assert.deepEqual(result.images, [{ attachment }])
  const calls = []
  const rpc = { call: async (...args) => { calls.push(args); return { ok: true, value: { mediaType: 'image/png', dataBase64: 'AA==' } } } }
  const image = result.images[0]
  assert.equal(await loadPreview(image, { rpc, loadImage: async ref => ref.attachmentId }), 'opaque')
  await assert.rejects(loadPreview(image, { rpc, loadImage: async () => { throw Error('refused') } }))
  assert.deepEqual(calls, [])
  assert.equal(await loadPreview(image, { rpc }), 'data:image/png;base64,AA==')
  const legacy = imageResult([text, { type: 'text', text: '- ../secret.png\n- generate/image/../secret.png' }])
  assert.equal(legacy.images.length, 1)
  await loadPreview(legacy.images[0], { rpc, cwd: '/work' })
  assert.deepEqual(calls, [
    ['/image-gen', 'image', attachment],
    ['/image-gen', 'file', { path: 'generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png', cwd: '/work' }],
  ])
})

test('image_generate registers only its owned slot and renders every 0.4 phase', () => {
  let component, dict, entry
  installImageView({
    get: () => undefined, effect: cb => cb(),
    locale: { register: (_, dictionaries) => { dict = dictionaries } },
    slots: {
      inject: (name, cb) => { assert.equal(name, 'tool.call.toolview'); return cb() },
      register: (definition, view) => { component = view; entry = definition },
    },
  })
  assert.equal(entry.key, 'image_generate')
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort())
  const render = (phase, block, lang = 'zh') => renderToStaticMarkup(createElement(component, {
    phase, block, t: key => dict[lang][key], ...entry.inject(),
  }))
  assert.match(render('preparing', {}), /正在生成/)
  assert.match(render('start', { argsRaw: JSON.stringify({ prompt: 'sky' }) }, 'en'), /sky/)
  assert.match(render('result', { isError: true }, 'en'), /Image generation failed/)
  const result = render('result', { content: [
    { type: 'image', attachment: { attachmentId: 'opaque' } },
    { type: 'text', text: '- generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png' },
  ] })
  assert.match(result, /正在加载图片/)
  assert.ok(result.includes('generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png'))
  assert.doesNotMatch(result, /opaque/)
  const failed = render('result', { isError: true, content: [
    { type: 'text', text: 'Failed\n- generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png\n\nImage references (for image_generate.referenceImages): [{"attachmentId":"opaque"}]' },
  ] })
  assert.match(failed, /role="alert"/)
  assert.ok(failed.includes('generate/image/image-2026-08-01T09-00-00-001Z-abcdef-1.png'))
  assert.doesNotMatch(failed, /opaque/)
})
