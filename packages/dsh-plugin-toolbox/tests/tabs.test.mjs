import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'

const require = createRequire(import.meta.url)
const desktop = process.versions.electron && process.env.DSH_INSTALL_DIR
const store = value => ({ getSnapshot: () => value, subscribe: () => () => {} })

async function mount(t, broken = new Set()) {
  let entry, settings, labels, view
  runInNewContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: value => { entry = value } } }, URL,
  })
  const passthrough = ({ children }) => children ?? null
  const client = entry.factory(id => {
    if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: store }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {
      Button: 'button', Switch: 'input', Tooltip: passthrough, IconQuestionOutlineRegular: 'svg',
    }
    return require(id)
  })
  const forms = new Map(Object.entries({
    toolbox: {}, web: {}, 'image-gen': { providers: [] },
    'web-search-provider': { providers: { openai: { endpoint: 'https://example.invalid/search', model: 'original' } } },
  }).map(([id, value]) => [id, store({ status: 'ready', writable: true, revision: 1, value })]))
  const services = {
    configForms: { get(id) {
      if (broken.has(id)) throw new Error('private diagnostic')
      return forms.get(id)
    } },
    locale: {
      register(ns, dict) { if (ns === 'dsh-toolbox') labels = dict.zh; return () => {} },
      bind: () => key => labels[key],
    },
    slots: {
      inject: (_, register) => register(),
      register(spec, component) {
        if (spec.name === 'settings.section') settings = { spec, component }
        return () => {}
      },
    },
  }
  const describe = async () => ({ ok: true, value: {} })
  if (desktop) {
    // Use the actual namespace proxy: a plain object cannot catch missing Cordis inject keys.
    const { Context, Service } = require(require.resolve('@deepseek-ai/cordis', { paths: [desktop] }))
    const ctx = new Context()
    t.after(() => ctx.fiber.dispose())
    await ctx.plugin(class Remote extends Service {
      constructor(ctx) { super(ctx, 'remote') }
      $on() { return () => {} }
    })
    await ctx.plugin(class Credentials extends Service {
      constructor(ctx) { super(ctx, 'remote:credentials') }
      describe = describe
    })
    for (const [id, value] of Object.entries(services)) ctx.provide(id, value)
    await ctx.plugin({ name: 'toolbox-tabs', inject: Array.from(client.inject), apply: client.apply })
  } else {
    const remote = { get credentials() {
      assert.ok(client.inject.includes('remote:credentials'))
      return { describe }
    } }
    client.apply({ ...services, effect: fn => fn(), get: key => key === 'remote' ? remote : services[key] })
  }
  const face = settings.spec.inject()
  await act(async () => {
    view = create(React.createElement(settings.component, {
      ...face, t: key => labels[key],
      useToolbox: select => select(face.hooks.toolbox.getSnapshot()),
      useRestart: select => select(face.hooks.restart.getSnapshot()),
    }))
  })
  t.after(() => act(() => { view.unmount() }))
  const panel = () => view.root.findByProps({ role: 'tabpanel', hidden: false })
  const click = async label => {
    const button = view.root.findAllByType('button').find(node => node.children[0] === label)
    assert.ok(button, label)
    const { role, id } = button.props
    await act(async () => { button.props.onClick() })
    if (role === 'tab') assert.equal(panel().props['aria-labelledby'], id)
  }
  return { panel, click }
}

test('built settings switch through all tabs and preserve a search draft', async t => {
  const { panel, click } = await mount(t)
  await click('搜索')
  const model = () => panel().findByProps({ placeholder: 'gpt-5.6-luna' })
  assert.equal(model().props.value, 'original')
  assert.equal(panel().findByProps({ type: 'password' }).props.disabled, false)
  await act(async () => { model().props.onChange({ currentTarget: { value: 'unsaved' } }) })
  await click('生图')
  assert.equal(panel().findByProps({ className: 'ig-grow' }).children[0], '供应商与模型')
  await click('常用')
  assert.ok(panel().findAllByType('input').length)
  await click('搜索')
  assert.equal(model().props.value, 'unsaved')
})

test('a failed search render leaves other tabs usable and can be retried locally', async t => {
  const broken = new Set(['web-search-provider'])
  const { panel, click } = await mount(t, broken)
  const expectedError = t.mock.method(console, 'error', () => {})
  await click('搜索')
  expectedError.mock.restore()
  assert.match(panel().findByProps({ role: 'alert' }).children[0], /加载失败/)
  assert.doesNotMatch(panel().findByProps({ role: 'alert' }).children.join(''), /private diagnostic/)
  await click('生图')
  assert.ok(panel().findAllByType('form').length)
  await click('常用')
  assert.ok(panel().findAllByType('input').length)
  await click('搜索')
  broken.clear()
  await click('重试')
  assert.equal(panel().findByProps({ type: 'password' }).props.disabled, false)
})
