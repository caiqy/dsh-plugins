import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { keyRef, providerId, type Settings, type Options } from './settings.js'

export interface Credential { writable: boolean; configured: boolean }
export interface Credentials {
  describe(refs: string[]): Promise<{ ok: boolean; value?: Record<string, Credential> }>
  set(ref: string, value: string): Promise<{ ok: boolean }>
}
export interface Draft { original: Options; options: Options; revision: number | undefined; secret: string; approvedEndpoint?: string }
export type Routing = { searchProvider?: string }

// The existing credential can still be active between two separate commits.
export function requiresApproval({ options, original, approvedEndpoint }: Draft) {
  return options.endpoint !== original.endpoint && options.endpoint !== approvedEndpoint
}

export function changes(draft: Draft) {
  return (['endpoint', 'model'] as const).filter(field => draft.options[field] !== draft.original[field])
    .map(field => ({ op: 'set' as const, path: ['providers', 'openai', field], value: draft.options[field] }))
}

/** A settings write and a credential write are separate commits. Never replay an accepted write. */
export async function save(draft: Draft, form: ConfigForm<Settings>, credentials?: Credentials) {
  const ops = changes(draft)
  try {
    const before = form.getSnapshot()
    if (!before.writable || before.status !== 'ready' || requiresApproval(draft)
      || draft.revision === undefined || before.revision !== draft.revision
      || (ops.length && !await form.mutate(ops, draft.revision))) return { error: 'settings', draft } as const
  } catch { return { error: 'settings', draft } as const }
  const secret = draft.secret.trim()
  if (secret) {
    const snapshot = form.getSnapshot()
    const next = { ...draft, original: draft.options, revision: snapshot.revision }
    try {
      if (snapshot.value?.providers.openai.endpoint === draft.options.endpoint
        && (await credentials?.set(keyRef, secret))?.ok) return { error: undefined } as const
    } catch { /* Transport errors may include the secret. */ }
    return { error: 'key', draft: next } as const
  }
  return { error: undefined } as const
}

/** Mutate just the search override; fetch settings belong to the host. */
export async function switchRoute(form: ConfigForm<Routing>, enable: boolean, revision: number) {
  const path = ['searchProvider']
  return form.mutate([enable ? { op: 'set', path, value: providerId } : { op: 'unset', path }], revision)
}
