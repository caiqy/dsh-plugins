import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'

export const formats: Record<string, string> = {
  'openai-images': 'OpenAI Images',
  'xai-images': 'xAI Images',
  'gemini-image': 'Gemini / Imagen',
  'openai-chat-image': 'OpenAI Chat Completions',
}

export type Model = { id: string; name: string }
export type Provider = {
  id: string
  name: string
  baseUrl: string
  apiFormat: string
  apiKeyEnv: string
  models: Model[]
}
export interface ImageConfig {
  enabled: boolean
  providerId: string
  modelId: string
  defaultSize: string
  defaultQuality: string
  providers: Provider[]
}

type RemoteResult<T> = { ok: true; value: T } | { ok: false }
export interface KeyInfo { configured: boolean; writable: boolean }
export interface Credentials {
  describe(refs: string[]): Promise<RemoteResult<Record<string, KeyInfo>>>
  set(ref: string, key: string): Promise<RemoteResult<void>>
}

export function blankProvider(): Provider {
  return { id: '', name: '', apiFormat: 'openai-images', baseUrl: '', apiKeyEnv: '', models: [{ id: '', name: '' }] }
}

const keyRef = (id: string) => `IMAGE_GEN_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
const imageKey = /^IMAGE_GEN_[A-Z0-9_]+_API_KEY$/
const providerSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'provider'

// Preserve legacy IDs and custom credential references, including after a rename.
export function prepareProvider(input: Provider, providers: Provider[]): Provider | 'name' | 'url' | 'model' | 'duplicate' | 'keyRef' | 'format' {
  const name = input.name.trim()
  if (!name) return 'name'
  if (!Object.hasOwn(formats, input.apiFormat)) return 'format'
  const baseUrl = input.baseUrl.trim()
  try {
    const url = new URL(baseUrl)
    const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127[.]\d+[.]\d+[.]\d+$/.test(url.hostname)
    if (url.username || url.password || url.search || url.hash
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) return 'url'
  } catch { return 'url' }
  const models = input.models.map(row => ({ id: row.id.trim(), name: row.name.trim() || row.id.trim() }))
  if (!models.length || models.some(model => !model.id)) return 'model'
  if (new Set(models.map(model => model.id)).size !== models.length) return 'duplicate'
  const slug = providerSlug(name)
  let id = input.id || slug
  if (!input.id) {
    let suffix = 2
    while (providers.some(row => row.id === id || row.apiKeyEnv === keyRef(id))) id = `${slug}-${suffix++}`
  }
  const apiKeyEnv = input.apiKeyEnv || keyRef(id)
  if (!imageKey.test(apiKeyEnv) || providers.some(p => p.id !== id && p.apiKeyEnv === apiKeyEnv)) return 'keyRef'
  return { id, name, baseUrl, apiFormat: input.apiFormat, apiKeyEnv, models }
}

// Deleting a provider never deletes credentials. Re-adding it must not silently reuse
// a key belonging to the previous endpoint, even for names with the same ASCII slug.
export async function allocateProvider(record: Provider, providers: Provider[], credentials: Credentials): Promise<Provider> {
  const slug = providerSlug(record.name)
  let suffix = 2
  let candidate = record
  for (let batch = 1; batch <= 64; batch *= 2) {
    const choices = []
    for (let i = 0; i < batch; i++) {
      choices.push(candidate)
      let id: string
      do { id = `${slug}-${suffix++}` }
      while (id === record.id || providers.some(p => p.id === id || p.apiKeyEnv === keyRef(id)))
      candidate = { ...record, id, apiKeyEnv: keyRef(id) }
    }
    const states = await describeKeys(credentials, choices.map(p => p.apiKeyEnv))
    const free = choices.find(p => states[p.apiKeyEnv]?.configured === false)
    if (free) return free
    if (!Object.keys(states).length) break
  }
  throw new Error('No unused image credential reference confirmed')
}

// Don't silently switch to a different billable model when deleting a provider or model.
export function catalogPatch(config: ImageConfig, id: string, record?: Provider): Partial<ImageConfig> {
  const providers = config.providers.slice()
  const index = providers.findIndex(provider => provider.id === id)
  if (index >= 0) providers.splice(index, 1, ...(record ? [record] : []))
  else if (record) providers.push(record)
  return config.providerId === id && !record?.models.some(model => model.id === config.modelId)
    ? { providers, providerId: '', modelId: '' }
    : { providers }
}

export async function describeKeys(credentials: Credentials, refs: string[]): Promise<Record<string, KeyInfo>> {
  const keys: Record<string, KeyInfo> = Object.create(null)
  const valid = [...new Set(refs.filter(ref => imageKey.test(ref)))]
  // The credentials controller rejects batches larger than 64.
  for (let i = 0; i < valid.length; i += 64) {
    const response = await credentials.describe(valid.slice(i, i + 64))
    if (response.ok) Object.assign(keys, response.value)
  }
  return keys
}

export type SaveResult = 'saved' | 'failed' | 'conflict' | 'keyFailed'

// The key is never part of a settings operation. A failed second write needs
// an edit of the already accepted provider, not another creation on retry.
export async function persistImageSettings(
  form: ConfigForm<ImageConfig>, revision: number, patch: Partial<ImageConfig>,
  secret?: { credentials: Credentials; ref: string; value: string },
): Promise<SaveResult> {
  const before = form.getSnapshot()
  if (before.revision !== revision) return 'conflict'
  if (!before.writable || before.status !== 'ready') return 'failed'
  try {
    const ops = Object.entries(patch).map(([field, value]) => ({ op: 'set' as const, path: [field], value }))
    if (!await form.mutate(ops, revision)) {
      return form.getSnapshot().revision !== revision ? 'conflict' : 'failed'
    }
  } catch { return 'failed' }
  if (secret?.value.trim()) {
    const accepted = form.getSnapshot().value?.providers.find(p => p.apiKeyEnv === secret.ref)
    const target = patch.providers?.find(p => p.apiKeyEnv === secret.ref)
    if (!target || accepted?.id !== target.id || accepted.baseUrl !== target.baseUrl) return 'conflict'
    try {
      if (!(await secret.credentials.set(secret.ref, secret.value.trim())).ok) return 'keyFailed'
    } catch { return 'keyFailed' }
  }
  return 'saved'
}
