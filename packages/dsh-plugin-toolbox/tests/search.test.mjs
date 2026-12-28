import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, apply } from '@caiqy/dsh-plugin-toolbox/search'
import { save, switchRoute } from '../lib/search/client-model.js'
import { defaults, keyRef, providerId } from '../lib/search/settings.js'
import { mapAlphaSearchResponse, searchOpenAI } from '../lib/search/openai.js'

test('OpenAI alpha search uses host input and signal, filters private output and does not follow redirects', async t => {
  let provider, sent, key = ''
  apply({ web: { registerSearchProvider(p) { provider = p } }, credentials: {
    resolve: async ref => { assert.equal(ref, keyRef); return { value: key } },
  } }, Config({}))
  assert.equal(provider.id, providerId)
  assert.ok(provider.available())
  assert.equal(await provider.ready(), false)
  await assert.rejects(provider.search({ query: 'alpha' }), { code: 'WEB_PROVIDER_ERROR' })
  key = 'test-private-key'
  const signal = new AbortController().signal
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url, ...init }
    return Response.json({ output: `answer ${key}\uE200cite\uE202r1\uE201 [wordlim: 15]`, encrypted_content: 'private', results: [
      { url: 'file:///tmp/no' }, { url: 'https://user@example.com/' }, { url: 'https://example.org/', title: key },
      { url: 'https://example.org/' + key }, null,
    ] })
  })
  const result = await provider.search({ query: 'alpha' }, signal)
  assert.equal(sent.url, defaults.endpoint)
  assert.equal(sent.signal, signal)
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.headers.authorization, 'Bearer ' + key)
  const body = JSON.parse(sent.body)
  assert.equal(body.input[0].content[0].text, 'alpha')
  assert.deepEqual(body.commands.search_query, [{ q: 'alpha' }])
  assert.deepEqual(result, { content: 'answer [REDACTED]', sources: [{ url: 'https://example.org/', title: '[REDACTED]' }], truncated: false })
})

test('credential resolution failures never expose the raw provider error', async () => {
  let provider
  apply({ web: { registerSearchProvider(p) { provider = p } }, credentials: {
    resolve: async () => { throw new Error('sensitive-store-error') },
  } }, Config({}))
  assert.equal(await provider.ready(), false)
  await assert.rejects(provider.search({ query: 'example' }), { message: 'OpenAI search API key is not configured.' })
})

test('search failures redact sensitive responses and preserve aborts', async t => {
  const options = { ...defaults, apiKey: 'private-test' }
  const request = { query: 'test' }
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(options.apiKey, { status: 403 }))
  await assert.rejects(searchOpenAI(request, { ...options, endpoint: 'https://user:pass@example.org' }), /Invalid search endpoint/)
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(searchOpenAI(request, options), { message: 'OpenAI search API error (HTTP 403).' })
  fetch.mock.mockImplementation(async () => { throw Error(options.apiKey) })
  await assert.rejects(searchOpenAI(request, options), { message: 'OpenAI search request failed or returned unreadable JSON.' })
  await assert.rejects(searchOpenAI(request, options, AbortSignal.abort()), { code: 'WEB_ABORTED' })
  assert.throws(() => mapAlphaSearchResponse({ output: 'ok', results: 'bad' }), /invalid response/)
})

test('search settings fence stale edits and endpoint changes; a partial failure retries only the key', async () => {
  const options = { ...defaults, endpoint: 'https://example.invalid/search' }
  const draft = { options, original: defaults, revision: 5, secret: 'test-value' }
  let state = { status: 'ready', writable: true, revision: 5, value: { providers: { openai: defaults } } }
  const writes = [], keys = []
  const form = { getSnapshot: () => state, mutate: async (ops, revision) => {
    writes.push({ ops, revision })
    state = { ...state, value: { providers: { openai: options } }, revision: revision + 1 }
    return true
  } }
  const credentials = { set: async (ref, secret) => { keys.push([ref, secret]); return { ok: keys.length > 1 } } }
  for (const patch of [{}, { approvedEndpoint: defaults.endpoint }, { approvedEndpoint: options.endpoint, revision: 4 }]) {
    assert.equal((await save({ ...draft, ...patch }, form, credentials)).error, 'settings')
  }
  assert.deepEqual([writes, keys], [[], []])
  const partial = await save({ ...draft, approvedEndpoint: options.endpoint }, form, credentials)
  assert.equal(partial.error, 'key')
  assert.equal((await save(partial.draft, form, credentials)).error, undefined)
  assert.deepEqual(writes, [{ ops: [{ op: 'set', path: ['providers', 'openai', 'endpoint'], value: options.endpoint }], revision: 5 }])
  assert.deepEqual(keys, [[keyRef, draft.secret], [keyRef, draft.secret]])
})

test('enabling and restoring search never touches web_fetch', async () => {
  const writes = []
  const form = { mutate: async (...args) => { writes.push(args); return true } }
  await switchRoute(form, true, 3)
  await switchRoute(form, false, 4)
  assert.deepEqual(writes, [
    [[{ op: 'set', path: ['searchProvider'], value: providerId }], 3],
    [[{ op: 'unset', path: ['searchProvider'] }], 4],
  ])
})
