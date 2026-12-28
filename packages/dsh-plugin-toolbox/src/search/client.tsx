import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { defaults, invalidField, keyRef, providerId, type Settings } from './settings.js'
import { changes, requiresApproval, save, switchRoute, type Credentials, type Credential, type Draft, type Routing } from './client-model.js'

function useForm<T>(form: ConfigForm<T>) {
  const read = () => form.getSnapshot()
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  return useSyncExternalStore(subscribe, read, read)
}

export function SearchSettings({ ctx, zh }: { ctx: Context; zh: boolean }) {
  const text = (cn: string, en: string) => zh ? cn : en
  const id = useId()
  const form = ctx.configForms.get<Settings>(providerId)
  const web = ctx.configForms.get<Routing>('web')
  const host = useForm(form)
  const route = useForm(web)
  const active = route.value?.searchProvider === providerId
  const remote = useMemo(() => ctx.get('remote'), [ctx]) as { credentials?: Credentials; $on?(event: string, fn: (ref: string) => void): () => void } | undefined
  const credentials = useMemo(() => remote?.credentials, [remote])
  const [draft, setDraft] = useState<Draft>()
  const [credential, setCredential] = useState<Credential | 'failed' | 'loading'>('loading')
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState<'save' | 'route'>()
  const busy = pending !== undefined
  const [feedback, setFeedback] = useState<'settings' | 'key' | 'route' | 'saved'>()

  useEffect(() => remote?.$on?.('credentials/reference-updated', ref => {
    if (ref === keyRef) setRefresh(value => value + 1)
  }), [remote])
  useEffect(() => {
    let cancelled = false
    setCredential('loading')
    async function load() {
      try {
        const result = await credentials?.describe([keyRef])
        if (!cancelled && result?.ok) {
          setCredential(result.value?.[keyRef] ?? { configured: false, writable: true })
          return
        }
      } catch { /* Never render a raw credentials error. */ }
      if (!cancelled) setCredential('failed')
    }
    void load()
    return () => { cancelled = true }
  }, [credentials, refresh, host.status])

  if (host.status !== 'ready' || !host.value) return <p role="status">{host.status === 'loading'
    ? text('正在读取搜索配置…', 'Loading search settings…') : text('搜索配置不可用，请检查工具箱的搜索条目。', 'Check the Toolbox search entry.')}</p>
  const original = host.value.providers?.openai ?? defaults
  const current: Draft = draft ?? { options: original, original, revision: host.revision, secret: '' }
  const invalid = invalidField(current.options)
  const disabled = busy || !host.writable || host.revision === undefined
  const canWriteKey = typeof credential === 'object' && credential.writable
  const configured = typeof credential === 'object' && credential.configured
  const dirty = Boolean(changes(current).length || current.secret.trim())
  const edit = (next: Draft | undefined) => { setDraft(next); setFeedback(undefined) }
  const canSave = !disabled && dirty && !invalid && !requiresApproval(current) && (!current.secret.trim() || canWriteKey)
  const submit = async () => {
    if (!canSave) return
    setPending('save')
    const result = await save(current, form, credentials)
    setDraft(result.error ? result.draft : undefined)
    setFeedback(result.error ?? 'saved')
    if (!result.error && current.secret.trim()) setRefresh(value => value + 1)
    setPending(undefined)
  }
  const toggle = async () => {
    if (busy || route.revision === undefined || !route.writable) return
    setPending('route')
    setFeedback(undefined)
    try {
      if (!await switchRoute(web, !active, route.revision)) setFeedback('route')
    } catch { setFeedback('route') } finally { setPending(undefined) }
  }
  const messages = {
    saved: text('搜索配置已保存', 'Search settings saved'),
    settings: text('未确认保存，密钥未写入。放弃修改后可加载最新配置。', 'Settings not confirmed. The key was not written. Discard to reload.'),
    key: text('搜索配置已保存，密钥未确认写入。输入已保留，请重试。', 'Settings saved. Key not confirmed. Retry without re-entering it.'),
    route: text('切换失败，请检查网页搜索提供方设置。', 'Could not change the web search provider.'),
  }
  return (
    <div className="toolbox-search" aria-busy={busy}>
      <style>{`
        .toolbox-search { display: grid; gap: 12px; grid-template-columns: minmax(0,1fr); }
        .toolbox-search h3 { font: inherit; font-weight: 500; margin: 0; }
        .toolbox-search p, .toolbox-search label { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
        .toolbox-search [role=alert] { color: var(--dsw-alias-label-error, var(--dsw-alias-label-primary)); }
        .toolbox-search .line { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: space-between; }
        .toolbox-search .route { border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 16px; margin-bottom: 4px; }
        .toolbox-search input:not([type=checkbox]) { display: block; box-sizing: border-box; width: 100%; margin-top: 4px; padding: 0 10px; min-height: 32px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }
        .toolbox-search .confirm { display: flex; gap: 8px; align-items: baseline; }
        @media (pointer: coarse) { .toolbox-search :is(input:not([type=checkbox]),button) { min-height: 44px; } }
        .toolbox-search input:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, currentColor); outline-offset: 1px; }
        .toolbox-search .actions { justify-content: end; margin-top: 4px; }
      `}</style>
      <div className="line route">
        <div><h3>{text('网页搜索提供方', 'Web search provider')}</h3>
          <p role="status">{route.status === 'loading' ? text('读取中…', 'Loading…')
            : route.status !== 'ready' ? text('无法读取当前选择', 'Selection unavailable')
            : active ? text('正在使用工具箱搜索', 'Using Toolbox Search')
              : route.value?.searchProvider ?? text('由 DSH 自动选择', 'Selected by DSH')}</p>
          {route.status === 'ready' && !route.writable && <p>{text('提供方选择为只读', 'Provider selection is read-only')}</p>}
        </div>
        <Button variant="outline" size="sm" disabled={busy || route.status !== 'ready' || !route.writable || route.revision === undefined
          || (!active && (dirty || !configured || Boolean(invalid)))} onClick={() => void toggle()}>
          {pending === 'route' ? text('切换中…', 'Switching…') : active ? text('恢复默认', 'Restore default') : text('使用工具箱搜索', 'Use Toolbox Search')}
        </Button>
      </div>
      <h3>{text('OpenAI 兼容接口', 'OpenAI-compatible search')}</h3>
      {(['endpoint', 'model'] as const).map(field => {
        const label = field === 'endpoint' ? text('接口地址（完整 URL）', 'Endpoint URL') : text('搜索模型', 'Search model')
        const change = (value: string) => edit({ ...current, options: { ...current.options, [field]: value },
          ...(field === 'endpoint' ? { approvedEndpoint: undefined } : {}) })
        return <div key={field}>
          <div className="line"><label htmlFor={`${id}-${field}`}>{label}</label>
            {current.options[field] !== defaults[field] && <Button variant="ghost" size="sm" disabled={disabled}
              aria-label={`${label} · ${text('使用默认值', 'Reset')}`} onClick={() => change(defaults[field])}>{text('使用默认值', 'Reset')}</Button>}
          </div>
          <input id={`${id}-${field}`} spellCheck={false} value={current.options[field]} disabled={disabled} aria-invalid={invalid === field}
            placeholder={defaults[field]} onChange={event => change(event.currentTarget.value)} />
          {invalid === field && <p role="alert">{field === 'endpoint' ? text('请填写不含登录信息和片段的 HTTP(S) 地址。', 'Enter an HTTP(S) URL without credentials or fragments.') : text('请填写模型 ID', 'Enter a model ID')}</p>}
        </div>
      })}
      <div>
        <label htmlFor={`${id}-key`}>{text('API 密钥', 'API key')} · {credential === 'loading' ? text('读取中', 'Loading')
          : credential === 'failed' ? text('状态未知', 'Unknown') : configured ? text('已配置', 'Configured') : text('未配置', 'Not configured')}</label>
        <input id={`${id}-key`} type="password" autoComplete="new-password" disabled={disabled || !canWriteKey}
          placeholder={configured ? text('留空保留现有密钥', 'Leave blank to keep the saved key') : ''}
          value={current.secret} onChange={event => edit({ ...current, secret: event.currentTarget.value })} />
        {credential === 'failed' && <Button variant="ghost" onClick={() => setRefresh(value => value + 1)}>{text('重新读取凭据状态', 'Retry reading key status')}</Button>}
        {typeof credential === 'object' && !credential.writable && <p>{text('此密钥由外部来源管理，请在原处修改。', 'Edit this key at its source.')}</p>}
      </div>
      {!active && <p>{text('保存接口和密钥后，点击「使用工具箱搜索」切换所有会话的网页搜索。', 'Save the endpoint and key, then select Use Toolbox Search for all sessions.')}</p>}
      {current.options.endpoint !== current.original.endpoint && invalid !== 'endpoint' && <label className="confirm">
        <input type="checkbox" disabled={disabled} checked={!requiresApproval(current)}
          onChange={event => edit({ ...current, approvedEndpoint: event.target.checked ? current.options.endpoint : undefined })} />
        {text('允许新地址使用现有密钥。替换密钥完成前（包括替换失败时），旧密钥仍会发往该地址。',
          'Allow this endpoint to use the current key, including while a replacement is pending or if it fails.')}
      </label>}
      {!host.writable && <p role="status">{text('当前配置为只读', 'Read-only settings')}</p>}
      {feedback && <p role={feedback === 'saved' ? 'status' : 'alert'}>{messages[feedback]}</p>}
      <div className="line actions">
        <Button variant="ghost" disabled={!draft || busy} onClick={() => edit(undefined)}>{text('放弃修改', 'Discard')}</Button>
        <Button variant="primary" disabled={!canSave} onClick={() => void submit()}>
          {pending === 'save' ? text('保存中…', 'Saving…') : text('保存', 'Save')}
        </Button>
      </div>
    </div>
  )
}
