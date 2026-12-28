import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Exercise the shipped browser artifact against public host contracts without restarting DSH.
test('Settings and More share confirmation, restart state, and the persisted force option', async () => {
  const require = createRequire(import.meta.url)
  let loaded, dictionaries
  const registrations = new Map()
  const helpCalls = [], switchCalls = [], buttonCalls = [], menuCalls = [], frames = [], requests = []
  let respond = async () => Response.json({ ok: true })

  runInNewContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: entry => { loaded = entry } } },
    requestAnimationFrame: callback => frames.push(callback),
    fetch: (...args) => { requests.push(args); return respond(...args) },
    Error, URL,
  })
  assert.equal(loaded.id, '@caiqy/dsh-plugin-toolbox')
  const client = loaded.factory(id => {
    // The host supplies this shared observable engine; its npm SDK is not a standalone runtime.
    if (id === '@deepseek-ai/dsh-client-store') return {
      createSnapshotStore: initial => {
        let snapshot = initial
        return { getSnapshot: () => snapshot, set: next => { snapshot = next } }
      },
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {
      Tooltip: props => { helpCalls.push(props); return props.children },
      IconQuestionOutlineRegular: () => React.createElement('svg', { 'aria-hidden': true }),
      Switch: props => {
        switchCalls.push(props)
        return React.createElement('button', { role: 'switch', 'aria-checked': props.checked, 'aria-label': props.label, disabled: props.disabled })
      },
      Button: props => {
        buttonCalls.push(props)
        return React.createElement('button', { type: 'button', disabled: props.disabled, onClick: props.onClick }, props.children)
      },
      MenuItemButton: props => {
        menuCalls.push(props)
        return React.createElement('button', { role: 'menuitem', disabled: props.disabled }, props.children)
      },
      Modal: props => props.open ? React.createElement('div', { role: 'dialog', 'aria-label': props.title }, props.children, props.footer) : null,
      IconRefreshOutlineRegular: () => React.createElement('svg', { 'aria-hidden': true }),
    }
    assert.ok(['react', 'react/jsx-runtime'].includes(id), `unexpected module: ${id}`)
    return require(id)
  })
  assert.deepEqual(Array.from(client.inject), ['slots', 'configForms', 'locale', 'remote', 'remote:credentials'])

  const writes = []
  let snapshot = { status: 'ready', value: { ptcGuard: 'off', ptcPrompt: true, allowForceRestart: false }, writable: true, revision: 1 }
  const form = {
    getSnapshot: () => snapshot,
    set: async (key, value) => { writes.push([key, value]); return true },
  }
  const disposers = []
  client.apply({
    get: () => undefined,
    effect: callback => { disposers.push(callback()) },
    locale: {
      register: (ns, dicts) => {
        if (ns === 'dsh-toolbox') dictionaries = dicts
        else assert.equal(ns, 'dsh-toolbox.image')
        return () => {}
      },
      bind: () => key => dictionaries.zh[key],
    },
    configForms: { get: ns => { assert.equal(ns, 'toolbox'); return form } },
    slots: {
      inject: (name, callback) => { disposers.push(callback()) },
      register: (entry, component) => {
        registrations.set(entry.name, { entry, component })
        return () => registrations.delete(entry.name)
      },
    },
  })
  const settings = registrations.get('settings.section')
  assert.equal(settings.entry.id, 'dsh-toolbox')
  assert.equal(settings.entry.label(), 'DSH 工具箱')
  const face = settings.entry.inject()
  assert.equal(face.hooks.toolbox, form)
  assert.equal(registrations.get('tool.call.toolview').entry.key, 'image_generate')
  for (const { entry } of registrations.values()) {
    if (entry.name === 'tool.call.toolview') continue
    assert.equal(entry.locale, 'dsh-toolbox')
    assert.equal(entry.inject(), face, 'all entry points share one controller')
  }
  assert.equal(await face.setSetting('allowForceRestart', true), true)
  assert.equal(await face.setSetting('ptcGuard', 'retry'), true)
  assert.equal(await face.setSetting('ptcMaxRetries', 5), true)
  assert.deepEqual(writes, [['allowForceRestart', true], ['ptcGuard', 'retry'], ['ptcMaxRetries', 5]])

  const render = (slot = 'settings.section', extra = {}) => {
    helpCalls.length = switchCalls.length = buttonCalls.length = menuCalls.length = 0
    return renderToStaticMarkup(React.createElement(registrations.get(slot).component, {
      ...face,
      useToolbox: selector => selector(snapshot),
      useRestart: selector => selector(face.hooks.restart.getSnapshot()),
      t: key => dictionaries.zh[key],
      ...extra,
    }))
  }
  const html = render()
  assert.match(html, /DSH 工具箱/)
  assert.deepEqual([...html.matchAll(/role="tab"[^>]*>([^<]+)/g)].map(match => match[1]), ['常用', '搜索', '生图'])
  assert.equal(html.match(/role="tabpanel"/g).length, 3)
  assert.equal(html.match(/aria-selected="true"/g).length, 1)
  assert.match(html, /aria-selected="true" tabindex="0">常用/i)
  assert.doesNotMatch(html, /VS Code|思考强度|兼容接口|运行诊断|仅记录|textarea|额外请求|强制结束进程/)
  assert.match(html, /重启 DSH Desktop/)
  assert.doesNotMatch(html, /精简工具描述/)
  assert.match(html, /参数防复读/)
  assert.equal(html.match(/type="radio"/g).length, 3)
  assert.equal(switchCalls.length, 2)
  assert.ok(switchCalls.every(item => !item.checked))
  switchCalls.find(item => item.label === '按 ID 读取会话').onChange(true)
  assert.deepEqual(writes.at(-1), ['sessionRead', true])
  assert.equal(helpCalls.length, 4)
  assert.ok(helpCalls.every(item => item.openOnClick && item.portal && item.children.props['aria-label']))
  assert.match(helpCalls[0].label, /自动重试.*当前步骤/)
  assert.doesNotMatch(html, /toolbox-max-retries/)
  assert.match(helpCalls[1].label, /session_read.*完全访问权限.*跨工作区/)
  assert.match(helpCalls[3].label, /未保存.*丢失/)
  snapshot = { ...snapshot, value: { ...snapshot.value, ptcGuard: 'observe' } }
  assert.equal(render(), html)
  snapshot = { ...snapshot, value: { ...snapshot.value, ptcGuard: 'retry' } }
  const retryHtml = render()
  assert.match(retryHtml, /可能产生费用/)
  assert.match(retryHtml, /每轮最多重试/)
  assert.equal(retryHtml.match(/<option /g).length, 5)
  assert.match(retryHtml, /value="3" selected=""/)
  snapshot = { ...snapshot, value: { ...snapshot.value, ptcMaxRetries: 5 } }
  assert.match(render(), /value="5" selected=""/)
  assert.match(render('settings.section', { t: key => dictionaries.en[key] }), /Max retries per turn/)
  snapshot = { ...snapshot, writable: false }
  assert.match(render(), /<select[^>]+disabled=""/)
  snapshot = { ...snapshot, writable: true }
  render()

  // Settings and More open the same dialog; neither requests a restart until confirmed.
  buttonCalls.find(button => button.children === '立即重启' || button.children === '正在重启…').onClick()
  assert.match(render('shell.overlay'), /确认重启/)
  buttonCalls.find(button => button.children === '取消').onClick()
  assert.equal(face.hooks.restart.getSnapshot().open, false)
  let dismissed = false
  assert.match(render('sidebar.panellist.actions', { onDismiss: () => { dismissed = true } }), /重启 DSH Desktop/)
  menuCalls[0].onSelect()
  assert.equal(dismissed, true)
  assert.equal(face.hooks.restart.getSnapshot().open, false, 'menu returns focus before opening modal')
  frames.shift()()
  assert.match(render('shell.overlay'), /后台任务和插件操作/)
  assert.equal(requests.length, 0)
  face.closeRestart()
  await face.confirmRestart()
  assert.equal(requests.length, 0, 'cancelled confirmation cannot trigger HTTP')

  // Pending state blocks repeat requests through either entry; a server failure permits retry.
  let release
  respond = () => new Promise(resolve => { release = resolve })
  face.requestRestart()
  const pending = face.confirmRestart()
  await face.confirmRestart()
  assert.equal(requests.length, 1)
  assert.equal(requests[0][0], '/api/toolbox/restart')
  assert.equal(requests[0][1].method, 'POST')
  assert.deepEqual(JSON.parse(requests[0][1].body), { allowForce: false })
  render('sidebar.panellist.actions')
  assert.equal(menuCalls[0].disabled, true)
  render()
  assert.equal(buttonCalls.find(button => button.children === '立即重启' || button.children === '正在重启…').disabled, true)
  release(Response.json({ ok: false, error: 'helper not ready' }))
  await pending
  assert.match(render('shell.overlay'), /helper not ready/)
  assert.equal(face.hooks.restart.getSnapshot().busy, false)

  respond = async () => { throw new Error('connection lost') }
  await face.confirmRestart()
  assert.match(render('shell.overlay'), /connection lost/)
  snapshot = { ...snapshot, value: { ...snapshot.value, allowForceRestart: true } }
  respond = async () => Response.json({ ok: true, message: 'scheduled', restartId: 'first' })
  assert.match(render('shell.overlay'), /超过 10 秒/)
  await face.confirmRestart()
  assert.deepEqual(JSON.parse(requests.at(-1)[1].body), { allowForce: true }, 'confirmation reads the latest saved preference')
  assert.match(render('shell.overlay'), /scheduled/)
  assert.equal(face.hooks.restart.getSnapshot().busy, true)
  face.closeRestart()
  face.requestRestart()
  await face.confirmRestart()
  assert.equal(requests.length, 3, 'closing and reopening never repeats an accepted restart')

  face.observeRestart({ state: 'failed', time: 99 })
  face.observeRestart({ state: 'started', time: 102, restartId: 'other' })
  assert.equal(face.hooks.restart.getSnapshot().busy, true, 'ignore missing and mismatched restart IDs, even newer successes')
  face.observeRestart({ state: 'failed', restartId: 'first' })
  assert.equal(face.hooks.restart.getSnapshot().busy, false)
  assert.match(render('shell.overlay'), /辅助程序报告失败/)
  respond = async () => Response.json({ ok: true, restartId: 'second' })
  await face.confirmRestart()
  face.stopChecking('first')
  face.observeRestart({ state: 'started', restartId: 'first' })
  assert.equal(face.hooks.restart.getSnapshot().busy, true)
  face.stopChecking('second')
  assert.equal(face.hooks.restart.getSnapshot().busy, false)
  assert.match(render('shell.overlay'), /未能确认重启结果/)
  respond = async () => Response.json({ ok: false }, { status: 409 })
  await face.confirmRestart()
  assert.match(render('shell.overlay'), /已有重启请求/)
  snapshot = { ...snapshot, writable: false }
  assert.match(render(), /只读/)
  assert.match(render(), /<select[^>]+disabled=""/)
  assert(switchCalls.every(item => item.disabled))
  snapshot = { ...snapshot, status: 'loading', value: undefined }
  assert.match(render(), /正在读取/)
  assert.equal(switchCalls.length, 0)
  render('sidebar.panellist.actions')
  assert.equal(menuCalls[0].disabled, true)
  snapshot = { ...snapshot, status: 'unavailable' }
  assert.match(render(), /配置暂不可用/)
  assert.equal(switchCalls.length, 0)
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  for (const dispose of disposers.reverse()) dispose?.()
  assert.equal(registrations.size, 0, 'plugin disposal removes all entry points')
})
