import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react'
import { imageProfile, resolveSize, sizeGuide } from './options.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  allocateProvider, blankProvider, catalogPatch, describeKeys, formats, persistImageSettings, prepareProvider,
  type Credentials, type ImageConfig, type KeyInfo, type Provider, type SaveResult,
} from './client-model.js'
export { installImageView } from './client-view.js'

const styles = `
.tb-image { min-width: 0; overflow-wrap: anywhere; font-size: 14px; line-height: 1.5; }
.tb-image form, .tb-image .ig-group { display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; }
.tb-image .ig-group { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
.tb-image .ig-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.tb-image .ig-grow { flex: 1 1 144px; min-width: 0; }
.tb-image .ig-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,160px),1fr)); gap: 12px; }
.tb-image .ig-model { align-items: end; }
.tb-image h3 { font-size: 14px; font-weight: 500; margin: 0; color: var(--dsw-alias-label-primary); }
.tb-image label, .tb-image .ig-note { display: grid; gap: 4px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.tb-image :is(input,select,button) { box-sizing: border-box; font: inherit; font-size: 13px; min-width: 0; min-height: 32px; max-width: 100%; padding: 4px 10px; color: var(--dsw-alias-label-primary); border-radius: 8px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); }
.tb-image :is(input,select) { width: 100%; }
.tb-image option { background: Canvas; color: CanvasText; }
.tb-image :is(button,select):enabled { cursor: pointer; }
.tb-image button:enabled:hover { background: var(--dsw-alias-interactive-bg-hover); }
.tb-image button[aria-pressed=true] { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }
.tb-image :disabled { opacity: .6; }
.tb-image :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
.tb-image .ig-save { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-color: transparent; }
.tb-image .ig-save:enabled:hover { background: var(--dsw-alias-button-primary-hover); }
.tb-image .ig-danger, .tb-image [role=alert] { color: var(--dsw-alias-state-error-primary); }
.tb-image .ig-switch { display: flex; align-items: center; justify-content: space-between; font-weight: 500; color: inherit; font-size: 14px; cursor: pointer; min-height: 32px; }
.tb-image .ig-switch input { appearance: none; flex: none; width: 36px; min-height: 20px; padding: 2px; border: none; border-radius: 12px; background: var(--dsw-alias-border-l3); cursor: inherit; margin: 0; }
.tb-image .ig-switch input::before { content: ''; display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-label-primary-foreground); }
.tb-image .ig-switch input:checked { background: var(--dsw-alias-brand-primary); }
.tb-image .ig-switch input:not(:checked)::before { background: var(--dsw-alias-switch-thumb); }
.tb-image .ig-switch input:checked::before { transform: translateX(16px); }
@media (forced-colors: active) { .tb-image .ig-switch input { appearance: auto; } }
@media (pointer: coarse) { .tb-image :is(input:not([type=checkbox]),select,button,.ig-switch) { min-height: 44px; } }
`

type Props = { ctx: Context; zh: boolean }
type Draft = { revision: number; changes: Partial<ImageConfig> } | { revision: number; provider: Provider; key: string }
type Notice = SaveResult | Exclude<ReturnType<typeof prepareProvider>, Provider> | 'keyValue'

export function ImageSettings({ ctx, zh }: Props) {
  const form = ctx.get('configForms')?.get<ImageConfig>('image-gen')
  const credentials: Credentials | undefined = ctx.get('remote')?.credentials
  return form ? <ImagePanel form={form} credentials={credentials} zh={zh} />
    : <div role="status">{zh ? '生图设置不可用' : 'Image settings unavailable'}</div>
}

function ImagePanel({ form, credentials, zh }: { form: ConfigForm<ImageConfig>; credentials?: Credentials; zh: boolean }) {
  const subscribe = useCallback((notify: () => void) => form.subscribe(notify), [form])
  const get = () => form.getSnapshot()
  const snap = useSyncExternalStore(subscribe, get, get)
  const [draft, setDraft] = useState<Draft>()
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const sizeId = useId()
  const [sizeTouched, setSizeTouched] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [keys, setKeys] = useState<Record<string, KeyInfo>>({})
  const [refresh, setRefresh] = useState(0)
  const providers = snap.value?.providers
  useEffect(() => {
    if (!credentials || !providers?.length) return
    let active = true
    void describeKeys(credentials, providers.map(p => p.apiKeyEnv)).then(
      info => { if (active) setKeys(info) },
      () => { if (active) setKeys({}) },
    )
    return () => { active = false }
  }, [credentials, providers, refresh])

  const t = (cn: string, en: string) => zh ? cn : en
  if (snap.status === 'loading') return <div role="status">{t('正在加载生图设置…', 'Loading image settings…')}</div>
  if (snap.status !== 'ready' || !providers || !snap.value || snap.revision === undefined) {
    return <div role="status">{t('生图设置不可用', 'Image settings unavailable')}</div>
  }
  const revision = snap.revision
  const config = snap.value
  const editor = draft && 'provider' in draft ? draft : undefined
  const provider = editor?.provider
  const changes = draft && 'changes' in draft ? draft.changes : undefined
  const current = { ...config, ...changes }
  const options = providers.flatMap(p => p.models.map(m => ({
    providerId: p.id, modelId: m.id, format: p.apiFormat, label: `${p.name || p.id} / ${m.name || m.id}`,
  })))
  const selected = options.findIndex(m => m.providerId === current.providerId && m.modelId === current.modelId)
  const profile = imageProfile(options[selected]?.format, current.modelId ?? '', providers.find(p => p.id === current.providerId)?.baseUrl)
  const size = current.defaultSize ?? '1024x1024'
  const quality = current.defaultQuality ?? 'auto'
  let dimensions: ReturnType<typeof resolveSize> | undefined
  let sizeError: string | undefined
  try { dimensions = resolveSize(profile, size, zh) }
  catch (error) { sizeError = (error as Error).message }
  const qualityError = !profile.qualities.includes(quality)
  const qualityLabels: Record<string, string> = {
    auto: t('自动', 'Auto'), low: t('低', 'Low'), medium: t('中', 'Medium'),
    high: t('高', 'High'), xhigh: t('超高', 'Extra high'), max: t('最高', 'Maximum'),
  }
  const noQuality = profile.kind === 'hint' || profile.kind === 'gemini' || profile.kind === 'imagen'
  const showError = (sizeTouched || !draft) && !!sizeError
  const disabled = busy || !snap.writable
  const stale = draft && !busy && draft.revision !== revision
  const messages: Record<Notice, string> = {
    saved: t('已保存', 'Saved'),
    failed: t('保存失败，修改已保留，请重试。', 'Could not save. Your edits are still here. Try again.'),
    conflict: t('设置已在别处更新。请先复制需要保留的修改，再取消并重新编辑。', 'Settings changed elsewhere. Copy your edits, then cancel and reopen.'),
    keyFailed: t('供应商已保存，但密钥写入失败。请检查凭据权限后重试。', 'Provider saved, but the key was not. Check credential permissions and retry.'),
    name: t('请填写供应商名称。', 'Enter a provider name.'),
    url: t('请使用 HTTPS 或本机回环 HTTP 地址，不含凭据、查询参数或片段。', 'Use HTTPS or loopback HTTP without credentials, query or fragment.'),
    model: t('每个模型都需要模型 ID。', 'Enter an ID for each model.'),
    duplicate: t('模型 ID 不能重复。', 'Model IDs must be unique.'),
    keyRef: t('密钥引用无效或已被占用，请重新添加供应商。', 'Invalid or shared key reference. Add the provider again.'),
    keyValue: t('密钥仅支持可打印的 ASCII 字符。', 'Use printable ASCII characters for the API key.'),
    format: t('请重新选择 API 格式。', 'Choose a supported API format.'),
  }

  function change(next: Partial<ImageConfig>) {
    setDraft({ revision: draft?.revision ?? revision, changes: { ...changes, ...next } })
    setNotice(undefined)
  }
  function edit(next: Provider, key = editor?.key ?? '') {
    setDraft({ revision: draft?.revision ?? revision, provider: next, key })
    setNotice(undefined)
    setDeleting(false)
  }
  function close(result?: Notice) {
    setDraft(undefined)
    setSizeTouched(false)
    setDeleting(false)
    setNotice(result)
  }
  async function save(remove = false) {
    if (!draft || disabled || stale) return
    if ('changes' in draft && (sizeError || qualityError) && (current.enabled || draft.changes.defaultSize !== undefined)) {
      setSizeTouched(true)
      return
    }
    setBusy(true)
    try {
      let result: SaveResult
      if ('changes' in draft) {
        const patch = draft.changes.defaultSize === undefined ? draft.changes : { ...draft.changes, defaultSize: dimensions?.size }
        result = await persistImageSettings(form, draft.revision, patch)
      } else if (remove) {
        result = await persistImageSettings(form, draft.revision, catalogPatch(config, draft.provider.id))
      } else {
        let record = prepareProvider(draft.provider, config.providers)
        if (typeof record === 'string') return setNotice(record)
        if (/[^ -~]/.test(draft.key.trim())) return setNotice('keyValue')
        if (!credentials && (!draft.provider.id || draft.key.trim())) return setNotice('failed')
        if (!draft.provider.id && credentials) record = await allocateProvider(record, config.providers, credentials)
        result = await persistImageSettings(form, draft.revision, catalogPatch(config, record.id, record),
          credentials && { credentials, ref: record.apiKeyEnv, value: draft.key })
        if (result === 'keyFailed') {
          setDraft({ revision: form.getSnapshot().revision ?? revision, provider: record, key: draft.key })
        }
      }
      if (result === 'saved') { close(result); setRefresh(n => n + 1) }
      else setNotice(result)
    } catch { setNotice('failed') }
    finally { setBusy(false) }
  }

  const message = stale ? 'conflict' : notice
  const actions = draft && <>
    {message && <div role="alert">{messages[message]}</div>}
    <div className="ig-row" style={{ justifyContent: 'flex-end' }}>
      {provider?.id && <button type="button" className="ig-danger" style={{ marginRight: 'auto' }} disabled={disabled || stale}
        onClick={() => setDeleting(!deleting)}>{deleting ? t('保留供应商', 'Keep provider') : t('移除供应商', 'Remove provider')}</button>}
      <button type="button" disabled={busy} onClick={() => close()}>{t('取消', 'Cancel')}</button>
      {!deleting && <button type="submit" className="ig-save" disabled={disabled || stale}>{busy ? t('保存中…', 'Saving…') : t('保存', 'Save')}</button>}
    </div>
    {deleting && <div className="ig-row">
      <span className="ig-grow">{t('移除该供应商和所有模型？已存密钥会保留。', 'Remove this provider and all its models? The stored key will remain.')}</span>
      <button type="button" className="ig-danger" disabled={disabled || stale} onClick={() => void save(true)}>{t('确认移除', 'Confirm removal')}</button>
    </div>}
  </>

  const update = (patch: Partial<Provider>) => { if (provider) edit({ ...provider, ...patch }) }
  const locked = disabled || !!editor
  return (
    <div className="tb-image" lang={zh ? 'zh-Hans' : 'en'} aria-busy={busy}>
      <style>{styles}</style>
      {!snap.writable && <div className="ig-note">{t('生图设置为只读', 'Image settings are read-only')}</div>}
      <form onSubmit={event => { event.preventDefault(); if (changes) void save() }}>
        <label className="ig-switch">{t('启用生图', 'Enable image generation')}
          <input type="checkbox" role="switch" checked={current.enabled} disabled={locked} onChange={e => change({ enabled: e.target.checked })} />
        </label>
        <label>{t('当前模型', 'Active model')}
          <select value={selected} disabled={locked || !options.length} onChange={e => {
            const row = options[Number(e.target.value)]
            setSizeTouched(true)
            change({ providerId: row?.providerId ?? '', modelId: row?.modelId ?? '' })
          }}>
            <option value={-1}>{options.length ? t('未选择', 'Not selected') : t('请先添加供应商和模型', 'Add a provider and model first')}</option>
            {options.map((m, i) => <option key={i} value={i}>{m.label}</option>)}
          </select>
        </label>
        {current.enabled && selected < 0 && <span role="status" className="ig-note">
          {t('请选择当前模型并保存后再生图。', 'Select an active model and save before generating images.')}
        </span>}
        <div className="ig-grid">
          <label>{t('默认尺寸', 'Default size')}
            <input disabled={locked} value={size} spellCheck={false} aria-describedby={sizeId}
              aria-invalid={showError || undefined} onBlur={() => setSizeTouched(true)}
              onChange={e => { setSizeTouched(false); change({ defaultSize: e.target.value }) }} />
          </label>
          <label>{t('默认质量', 'Default quality')}
            <select disabled={locked || (noQuality && !qualityError)} value={quality} onChange={e => change({ defaultQuality: e.target.value })}>
              {profile.qualities.map(q => <option key={q} value={q}>{qualityLabels[q] ?? q}</option>)}
              {qualityError && <option value={quality} disabled>{qualityLabels[quality] ?? quality}</option>}
            </select>
          </label>
        </div>
        <div className="ig-row" role="group" aria-label={t('推荐尺寸', 'Suggested sizes')}>
          {['auto', ...profile.examples].map(example => <button key={example} type="button" disabled={locked}
            aria-pressed={example === dimensions?.size} onClick={() => { setSizeTouched(false); change({ defaultSize: example }) }}>
            {example === 'auto' ? t('自动', 'Auto') : example.replace('x', ' × ')}
          </button>)}
        </div>
        <div id={sizeId} className="ig-note">
          <span>{t('可输入宽x高或 auto。', 'Enter WIDTHxHEIGHT or auto. ')}{sizeGuide(profile, zh)}</span>
          {dimensions?.aspectRatio && <span>{t('将请求：', 'Request: ')}{dimensions.request}</span>}
          {showError && <span role="alert">{sizeError}</span>}
        </div>
        {qualityError ? <span role="alert">{t('此模型不支持原质量，请重新选择。', 'Choose a supported quality for this model.')}</span>
          : noQuality ? <span className="ig-note">{t('此接口不发送质量参数。', 'Quality is not sent for this protocol.')}</span>
            : profile.kind === 'grok' && <span className="ig-note">{t('xAI 的高质量按中等发送。', 'xAI maps high quality to medium.')}</span>}
        {changes && actions}
        {!draft && notice === 'saved' && <span role="status" className="ig-note">{messages.saved}</span>}
      </form>
      <div className="ig-group">
        <div className="ig-row">
          <h3 className="ig-grow">{t('供应商与模型', 'Providers and models')}</h3>
          <button type="button" disabled={disabled || !!draft} onClick={() => edit(blankProvider())}>{t('添加供应商', 'Add provider')}</button>
        </div>
        {provider && editor && <form onSubmit={event => { event.preventDefault(); if (!deleting) void save() }}>
          <div className="ig-grid">
            <label>{t('供应商名称', 'Provider name')}
              <input required autoFocus disabled={disabled} value={provider.name} onChange={e => update({ name: e.target.value })} />
            </label>
            <label>{t('API 格式', 'API format')}
              <select disabled={disabled} value={provider.apiFormat} onChange={e => update({ apiFormat: e.target.value })}>
                {Object.entries(formats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
          <label>Base URL
            <input required type="url" spellCheck={false} disabled={disabled} value={provider.baseUrl}
              placeholder={provider.apiFormat === 'gemini-image' ? 'https://generativelanguage.googleapis.com/v1beta' : provider.apiFormat === 'xai-images' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1'}
              onChange={e => update({ baseUrl: e.target.value })} />
          </label>
          <label>API Key{provider.apiKeyEnv && ' · ' + provider.apiKeyEnv}
            <input type="password" autoComplete="new-password" value={editor.key} onChange={e => edit(provider, e.target.value)}
              disabled={disabled || !credentials || keys[provider.apiKeyEnv]?.writable === false}
              placeholder={provider.id ? t('留空保留已存密钥', 'Leave blank to keep the stored key') : t('密钥仅存入 DSH 凭据', 'Stored in DSH credentials only')} />
          </label>
          {(!credentials || keys[provider.apiKeyEnv]?.writable === false) && <span className="ig-note">{t('当前无法写入凭据', 'Credentials are not writable')}</span>}
          {provider.id && provider.baseUrl.trim() !== providers.find(p => p.id === provider.id)?.baseUrl &&
            <label className="ig-row"><input type="checkbox" required key={provider.baseUrl} style={{ width: 16 }} />
              {t('允许新地址使用已存密钥。若新密钥写入失败，仍会使用旧密钥。',
                'Allow this URL to use the stored key. If the new key cannot be saved, the old key will still be used.')}
            </label>}
          {provider.models.map((row, i) => {
            const patch = (value: Partial<typeof row>) => update({ models: provider.models.map((m, j) => j === i ? { ...m, ...value } : m) })
            return <div className="ig-row ig-model" key={i}>
              <label className="ig-grow">{t('模型 ID', 'Model ID')}
                <input required disabled={disabled} spellCheck={false} value={row.id} onChange={e => patch({ id: e.target.value })} />
              </label>
              <label className="ig-grow">{t('显示名称（可选）', 'Display name (optional)')}
                <input disabled={disabled} value={row.name} onChange={e => patch({ name: e.target.value })} />
              </label>
              {provider.models.length > 1 && <button type="button" disabled={disabled} aria-label={t('移除模型 ', 'Remove model ') + (i + 1)}
                onClick={() => update({ models: provider.models.filter((_, j) => j !== i) })}>{t('移除', 'Remove')}</button>}
            </div>
          })}
          <div><button type="button" disabled={disabled} onClick={() => update({ models: [...provider.models, { id: '', name: '' }] })}>
            {t('添加模型', 'Add model')}
          </button></div>
          {actions}
        </form>}
        {providers.map(row => {
          const key = keys[row.apiKeyEnv]
          return <div className="ig-row" key={row.id}>
            <div className="ig-grow">
              <div>{row.name || row.id}</div>
              <div className="ig-note">{formats[row.apiFormat] || row.apiFormat} · {row.models.length}{t(' 个模型', row.models.length === 1 ? ' model' : ' models')} · {
                !key ? t('密钥状态未知', 'Key status unknown') : key.configured ? t('已配置密钥', 'Key configured') : t('未配置密钥', 'No key')
              }</div>
            </div>
            <button type="button" disabled={disabled || !!draft} onClick={() => edit(row)} aria-label={t('编辑 ', 'Edit ') + row.name}>{t('编辑', 'Edit')}</button>
          </div>
        })}
      </div>
    </div>
  )
}
