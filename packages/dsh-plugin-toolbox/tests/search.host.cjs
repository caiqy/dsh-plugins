// Run with Desktop's Electron in Node mode, using the installed DSH web runtime.
const assert = require('node:assert/strict')
const load = id => require(require.resolve('@deepseek-ai/' + id, { paths: [process.env.DSH_INSTALL_DIR] }))
const plugin = require('@caiqy/dsh-plugin-toolbox/search')
const { Context } = load('cordis')
const ctx = new Context()
const original = globalThis.fetch
async function run() {
  const calls = []
  let key = ''
  ctx.provide('credentials', { resolve: async ref => {
    assert.equal(ref, 'DSH_WEB_SEARCH_OPENAI_API_KEY')
    return key ? { value: key } : undefined
  } })
  await ctx.plugin(load('dsh-web').WebRuntime, { searchProvider: plugin.name, fetchProvider: 'http' })
  ctx.web.registerFetchProvider({ id: 'http', available: () => true, fetch: async req => ({ url: req.url, statusCode: 200 }) })
  globalThis.fetch = async (url, options) => {
    calls.push([url, JSON.parse(options.body).model, options.headers.authorization])
    return Response.json({ output: 'ok', results: [{ url: 'https://example.org/a' }, { url: 'https://example.org/b' }] })
  }
  const fiber = await ctx.plugin(plugin, {})
  assert.equal(await ctx.web.searchReady(), false)
  key = 'test-one'
  assert.equal(await ctx.web.searchReady(), true)
  const value = await ctx.web.search({ query: 'example', maxResults: 1 })
  assert.equal(value.sources.length, 1)
  assert.equal(value.truncated, true)
  key = 'test-two'
  fiber.update({ providers: { openai: { endpoint: 'https://example.invalid/search', model: 'model-two' } } })
  await fiber.await()
  await ctx.web.search({ query: 'updated' })
  assert.deepEqual(calls, [
    ['https://api.openai.com/v1/alpha/search', 'gpt-5.6-luna', 'Bearer test-one'],
    ['https://example.invalid/search', 'model-two', 'Bearer test-two'],
  ])
  await fiber.dispose()
  assert.equal(ctx.web.listProviders().search.length, 0)
  assert.equal((await ctx.web.fetch({ url: 'https://example.org' })).statusCode, 200)
  console.log('Search host OK: registration, readiness, result cap, live config/key, disposal, fetch isolation')
}
run().finally(async () => { globalThis.fetch = original; await ctx.fiber.dispose() }).catch(error => { console.error(error); process.exitCode = 1 })
