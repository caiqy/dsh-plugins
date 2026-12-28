import { defaultRetries, retryChoices } from './ptc-guard.js'
import type { GuardMode } from './ptc-stream.js'
import { Component, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { SearchSettings } from './search/client.js'
import { ImageSettings, installImageView } from './image/client.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Switch, Button, MenuItemButton, Modal, Tooltip, IconQuestionOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { zh, en } from './labels.js'

export const inject = ['slots', 'configForms', 'locale', 'remote', 'remote:credentials']

interface ToolboxConfig {
  sessionRead: boolean
  ptcGuard: GuardMode
  ptcMaxRetries: number
  allowForceRestart: boolean
}

interface RestartResponse {
  restartId?: string
  ok: boolean
  message?: string
  error?: string
}

// Host slot contracts; the pinned settings SDK does not import their owners.
// Only the consumed sidebar prop is needed; inject waits for slots on older hosts.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'shell.overlay': { kind: 'list'; scope: 'root' }
    'sidebar.panellist.actions': { kind: 'list'; scope: 'root'; owner: { onDismiss: () => void } }
  }
}

interface RestartState {
  restartId?: string
  open: boolean
  busy: boolean
  message: string | null
  error: string | null
}

interface ToolboxFace {
  ctx: Context
  hooks: { toolbox: ConfigForm<ToolboxConfig>; restart: SnapshotStore<RestartState> }
  setSetting<K extends keyof ToolboxConfig>(key: K, value: ToolboxConfig[K]): Promise<boolean>
  requestRestart(): void
  closeRestart(): void
  confirmRestart(): Promise<void>
  stopChecking(restartId: string): void
  observeRestart(result: RestartResult): void
}

type PageProps = PropsRuntime<'settings.section'> & PropsLocale<'dsh-toolbox'> & InjectFace<ToolboxFace>

interface RestartResult { state: 'unknown' | 'started' | 'pending' | 'failed'; restartId?: string }

function SettingRow({ label, hint, help, children }: { label: string; hint: string; help: string; children: ReactNode }) {
  return (
    <div className="toolbox-row">
      <div className="toolbox-label">
        {label}
        <Tooltip label={hint} side="bottom" maxWidth={280} portal openOnClick>
          <Button variant="ghost" size="sm" aria-label={label + ' · ' + help} style={{ width: 28, padding: 0, color: 'var(--dsw-alias-label-secondary)' }}>
            <IconQuestionOutlineRegular size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
      {children}
    </div>
  )
}

const tabs = ['general', 'search', 'image'] as const
type Tab = typeof tabs[number]

// Keep the tab bar and other drafts mounted if a panel fails. Never display raw service errors.
class PanelBoundary extends Component<{ zh: boolean; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  render() {
    if (!this.state.failed) return this.props.children
    const { zh } = this.props
    return (
      <>
        <p role="alert">{zh ? '此页设置加载失败，请重试或切换到其他标签。' : 'Could not load these settings. Try again or switch tabs.'}</p>
        <Button variant="outline" size="sm" onClick={() => this.setState({ failed: false })}>
          {zh ? '重试' : 'Retry'}
        </Button>
      </>
    )
  }
}

function ToolboxPage(props: PageProps) {
  const { ctx, t } = props
  const zh = t('general') === '常用'
  const id = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const [active, setActive] = useState<Tab>('general')
  // Only read credential status on first visit. Keep drafts alive across tab changes.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(['general']))
  function select(tab: Tab) {
    if (!visited.has(tab)) setVisited(previous => new Set(previous).add(tab))
    setActive(tab)
  }
  return (
    <section className="dsh-toolbox" lang={zh ? 'zh-Hans' : 'en'} aria-labelledby={`${id}-title`}>
      <style>{`
        .dsh-toolbox { font-size: 14px; line-height: 1.5; color: var(--dsw-alias-label-primary); min-width: 0; }
        .dsh-toolbox > h2 { font-size: 18px; font-weight: 600; margin: 0 0 12px; }
        .toolbox-tabs { display: flex; gap: 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 20px; overflow-x: auto; }
        .toolbox-tabs button { cursor: pointer; background: none; border: 0; padding: 0 4px; min-width: max-content; min-height: 40px; font: inherit; color: var(--dsw-alias-label-secondary); border-bottom: 2px solid transparent; }
        .toolbox-tabs button:hover, .toolbox-tabs button[aria-selected=true] { color: var(--dsw-alias-label-primary); }
        .toolbox-tabs button[aria-selected=true] { border-color: currentColor; font-weight: 500; }
        .toolbox-tabs button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, currentColor); outline-offset: -3px; }
        .dsh-toolbox > [role=tabpanel][hidden] { display: none; }
        @media (pointer: coarse) { .toolbox-tabs button { min-height: 44px; min-width: 44px; } }
      `}</style>
      <h2 id={`${id}-title`}>{t('title')}</h2>
      <div role="tablist" className="toolbox-tabs" aria-labelledby={`${id}-title`}>
        {tabs.map((tab, index) => (
          <button type="button" role="tab" key={tab} id={`${id}-${tab}`} aria-controls={`${id}-${tab}-panel`}
            ref={button => { buttons.current[index] = button }} aria-selected={active === tab} tabIndex={active === tab ? 0 : -1}
            onClick={() => select(tab)} onKeyDown={event => {
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : event.key === 'ArrowRight' ? (index + 1) % tabs.length
                  : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1
              if (next < 0) return
              event.preventDefault()
              select(tabs[next]!)
              buttons.current[next]?.focus()
            }}>{t(tab)}</button>
        ))}
      </div>
      {tabs.map(tab => (
        <div role="tabpanel" key={tab} id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`} hidden={active !== tab}>
          {visited.has(tab) && (
            <PanelBoundary zh={zh}>
              {tab === 'general' ? <GeneralSettings {...props} />
                : tab === 'search' ? <SearchSettings ctx={ctx} zh={zh} /> : <ImageSettings ctx={ctx} zh={zh} />}
            </PanelBoundary>
          )}
        </div>
      ))}
    </section>
  )
}

function GeneralSettings({ useToolbox, useRestart, setSetting, requestRestart, t }: PageProps) {
  const host = useToolbox(value => value)
  const restarting = useRestart(value => value.busy)
  const [feedback, setFeedback] = useState<'saving' | 'failed'>()
  const available = host.status === 'ready' && host.value !== undefined
  const saving = feedback === 'saving'
  const disabled = !available || !host.writable || saving || restarting
  const selected = host.value?.ptcGuard
  const mode = selected === 'retry' || selected === 'stop' ? selected : 'off'
  const change = async <K extends keyof ToolboxConfig>(key: K, value: ToolboxConfig[K]) => {
    if (disabled) return
    setFeedback('saving')
    try {
      setFeedback(await setSetting(key, value) ? undefined : 'failed')
    } catch {
      setFeedback('failed')
    }
  }

  return (
    <div className="toolbox-general" aria-busy={saving || restarting}>
      <style>{`
        .toolbox-general p { font-size: 13px; color: var(--dsw-alias-label-secondary); margin: 4px 0; }
        .toolbox-general h3 { font-size: 14px; font-weight: 500; margin: 0 0 4px; }
        .toolbox-general section + section { border-top: 1px solid var(--dsw-alias-border-l1); margin-top: 12px; padding-top: 16px; }
        .dsh-toolbox .toolbox-row { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; padding: 9px 0; }
        .dsh-toolbox .toolbox-label { display: inline-flex; align-items: center; min-height: 30px; }
        .dsh-toolbox .toolbox-limit { padding-top: 0; font-size: 13px; gap: 10px; }
        .dsh-toolbox .toolbox-limit-copy { display: flex; flex: 1; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; }
        .dsh-toolbox .toolbox-limit span { color: var(--dsw-alias-label-secondary); font-size: 12px; }
        .dsh-toolbox .toolbox-limit select { font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); padding: 0 8px; min-width: 70px; height: 30px; }
        .dsh-toolbox .toolbox-limit option { color: CanvasText; background-color: Canvas; }
        .dsh-toolbox .toolbox-modes { display: inline-flex; padding: 3px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-interactive-bg-hover); }
        .dsh-toolbox .toolbox-modes label { position: relative; flex: 1 0 auto; }
        .dsh-toolbox .toolbox-modes input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
        .dsh-toolbox .toolbox-modes span { display: block; text-align: center; font-size: 13px; line-height: 28px; min-width: 3em; padding: 0 10px; border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-secondary); }
        .dsh-toolbox .toolbox-modes input:checked + span { background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-soft); color: var(--dsw-alias-label-primary); font-weight: 500; }
        .dsh-toolbox .toolbox-modes input:focus-visible + span { outline: 2px solid var(--dsw-focus-ring-color, currentColor); }
        .dsh-toolbox .toolbox-modes input:disabled { cursor: default; }
        .dsh-toolbox .toolbox-modes input:disabled + span { opacity: .5; }
        @media (forced-colors: active) { .dsh-toolbox .toolbox-modes input:checked + span { box-shadow: none; text-decoration: underline; } }
      `}</style>
      {available ? (
        <>
          <section aria-label={t('ptcGroup')}>
            <h3>{t('ptcGroup')}</h3>
            <SettingRow label={t('ptcTitle')} hint={t('ptcHint')} help={t('help')}>
              <div className="toolbox-modes" role="radiogroup" aria-label={t('ptcTitle')}>
                {(['off', 'stop', 'retry'] as const).map(option => (
                  <label key={option}>
                    <input type="radio" name="toolbox-ptc-guard" disabled={disabled} value={option}
                      checked={mode === option} onChange={() => void change('ptcGuard', option)} />
                    <span>{t(option)}</span>
                  </label>
                ))}
              </div>
            </SettingRow>
            {mode === 'retry' && (
              <div className="toolbox-row toolbox-limit">
                <div className="toolbox-limit-copy">
                  <label htmlFor="toolbox-max-retries">{t('retryLimit')}</label>
                  <span id="toolbox-retry-cost" role="status">{t('retryCost')}</span>
                </div>
                <select id="toolbox-max-retries" disabled={disabled} aria-describedby="toolbox-retry-cost"
                  value={host.value?.ptcMaxRetries ?? defaultRetries}
                  onChange={event => void change('ptcMaxRetries', Number(event.currentTarget.value))}>
                  {retryChoices.map(n => <option key={n} value={n}>{n}{t('retryUnit') && ` ${t('retryUnit')}`}</option>)}
                </select>
              </div>
            )}
          </section>
          <section aria-label={t('historyGroup')}>
            <h3>{t('historyGroup')}</h3>
            <SettingRow label={t('sessionRead')} hint={t('sessionReadHint')} help={t('help')}>
              <Switch label={t('sessionRead')} checked={host.value?.sessionRead ?? false} disabled={disabled}
                onChange={value => void change('sessionRead', value)} />
            </SettingRow>
          </section>
          <section aria-label={t('restartGroup')}>
            <h3>{t('restartGroup')}</h3>
            <SettingRow label={t('restartTitle')} hint={t('restartHint')} help={t('help')}>
              <Button variant="outline" size="sm" disabled={restarting || saving} onClick={requestRestart}>
                {restarting ? t('restarting') : t('restartButton')}
              </Button>
            </SettingRow>
            <SettingRow label={t('forceRestartTitle')} hint={t('forceRestartDescription')} help={t('help')}>
              <Switch label={t('forceRestartTitle')} checked={host.value?.allowForceRestart ?? false} disabled={disabled}
                onChange={value => void change('allowForceRestart', value)} />
            </SettingRow>
          </section>
          {!host.writable && <p role="status">{t('readOnly')}</p>}
          {feedback && <p role={saving ? 'status' : 'alert'}>{t(feedback)}</p>}
        </>
      ) : (
        <p role="status">{t(host.status === 'loading' ? 'loading' : 'unavailable')}</p>
      )}
    </div>
  )
}

type RestartProps = PropsLocale<'dsh-toolbox'> & InjectFace<ToolboxFace>

function RestartMenuItem({ onDismiss, useToolbox, useRestart, requestRestart, t }: PropsRuntime<'sidebar.panellist.actions'> & RestartProps) {
  const available = useToolbox(value => value.status === 'ready' && value.value !== undefined)
  const busy = useRestart(value => value.busy)
  return (
    <MenuItemButton
      icon={<IconRefreshOutlineRegular size={16} aria-hidden="true" />}
      disabled={!available || busy}
      onSelect={() => {
        onDismiss()
        // Let the menu return focus to its trigger before the modal takes it.
        requestAnimationFrame(requestRestart)
      }}
    >
      {busy ? t('restarting') : t('restartTitle')}
    </MenuItemButton>
  )
}

function RestartDialog({ useToolbox, useRestart, closeRestart, confirmRestart, observeRestart, stopChecking, t }: RestartProps) {
  const host = useToolbox(value => value)
  const state = useRestart(value => value)
  // A ready worker can still fail after the HTTP response (e.g. graceful exit timeout).
  useEffect(() => {
    const restartId = state.restartId
    if (!restartId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const deadline = setTimeout(() => {
      controller.abort()
      stopChecking(restartId)
    }, 120_000)
    const check = async () => {
      try {
        const response = await fetch(`/api/toolbox/restart/status?restartId=${encodeURIComponent(restartId)}`, { signal: controller.signal })
        if (response.ok && !controller.signal.aborted) observeRestart((await response.json() as { restart: RestartResult }).restart)
      } catch { /* The host normally disconnects while restarting. */ }
      if (!controller.signal.aborted) timer = setTimeout(check, 3000)
    }
    timer = setTimeout(check, 3000)
    return () => { clearTimeout(timer); clearTimeout(deadline); controller.abort() }
  }, [state.restartId, observeRestart, stopChecking])
  const available = host.status === 'ready' && host.value !== undefined
  return (
    <Modal
      open={state.open}
      title={t('restartTitle')}
      closeLabel={t(state.busy ? 'close' : 'cancel')}
      onClose={closeRestart}
      footer={(
        <>
          <Button variant="ghost" onClick={closeRestart} data-modal-autofocus>{t(state.busy ? 'close' : 'cancel')}</Button>
          <Button variant="primary" disabled={!available || state.busy} onClick={() => void confirmRestart()}>
            {state.busy ? t('restarting') : t('confirm')}
          </Button>
        </>
      )}
    >
      <p>{t('restartConfirm')}</p>
      {host.value?.allowForceRestart && <p>{t('forceRestartDescription')}</p>}
      {!available && <p role="status">{t(host.status === 'loading' ? 'loading' : 'unavailable')}</p>}
      {state.message && <p role="status">{state.message}</p>}
      {state.error && <p role="alert">{t('restartFailed')}{state.error}</p>}
    </Modal>
  )
}

/** Add Settings and More entries using the same confirmation and restart state. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('dsh-toolbox', { zh, en }), 'toolbox: dictionaries')
  const t = ctx.locale.bind('dsh-toolbox')
  installImageView(ctx)
  const form = ctx.configForms.get<ToolboxConfig>('toolbox')
  const restart = createSnapshotStore<RestartState>({ open: false, busy: false, message: null, error: null })
  const face: ToolboxFace = {
    ctx,
    hooks: { toolbox: form, restart },
    setSetting: (key, value) => form.set(key, value),
    requestRestart: () => {
      const state = restart.getSnapshot()
      restart.set({ ...state, open: true, message: state.busy ? state.message : null, error: null })
    },
    closeRestart: () => restart.set({ ...restart.getSnapshot(), open: false }),
    stopChecking: restartId => {
      const state = restart.getSnapshot()
      if (state.restartId !== restartId) return
      restart.set({ open: state.open, busy: false, message: t('unconfirmed'), error: null })
    },
    observeRestart: result => {
      const state = restart.getSnapshot()
      if (!state.restartId || result.restartId !== state.restartId) return
      if (result.state === 'failed' || result.state === 'started') {
        restart.set({ open: state.open, busy: false,
          message: result.state === 'started' ? t('started') : null,
          error: result.state === 'failed' ? t('failedRestart') : null,
        })
      }
    },
    confirmRestart: async () => {
      const state = restart.getSnapshot()
      if (!state.open || state.busy) return
      const host = form.getSnapshot()
      if (host.status !== 'ready' || !host.value) return
      restart.set({ open: true, busy: true, message: t('restartingNotice'), error: null })
      try {
        const resp = await globalThis.fetch('/api/toolbox/restart', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ allowForce: host.value.allowForceRestart }),
        })
        if (resp.status === 409) throw new Error(t('alreadyRestarting'))
        if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`)
        const result = (await resp.json()) as RestartResponse
        if (!result.ok) throw new Error(result.error || t('restartFailed'))
        if (!result.restartId) {
          restart.set({ ...restart.getSnapshot(), busy: false, message: t('unconfirmed'), error: null })
          return
        }
        restart.set({ ...restart.getSnapshot(), restartId: result.restartId, message: result.message || t('restartingNotice') })
      } catch (err) {
        restart.set({ ...restart.getSnapshot(), busy: false, message: null, error: err instanceof Error ? err.message : String(err) })
      }
    },
  }

  ctx.slots.inject('sidebar.panellist.actions', () =>
    ctx.slots.register({ name: 'sidebar.panellist.actions', id: 'toolbox.restart', order: 80, locale: 'dsh-toolbox', inject: () => face }, RestartMenuItem),
  )
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'toolbox.restart', locale: 'dsh-toolbox', inject: () => face }, RestartDialog),
  )

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'dsh-toolbox',
        order: 80,
        label: () => t('title'),
        locale: 'dsh-toolbox',
        inject: () => face,
      },
      ToolboxPage,
    ),
  )
}
