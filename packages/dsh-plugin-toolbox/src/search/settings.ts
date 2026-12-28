export const providerId = 'web-search-provider'
export const keyRef = 'DSH_WEB_SEARCH_OPENAI_API_KEY'
export const defaults = { endpoint: 'https://api.openai.com/v1/alpha/search', model: 'gpt-5.6-luna' }
export type Options = typeof defaults
export interface Settings { provider: string; providers: { openai: Options } }

export function invalidField({ endpoint, model }: Options): keyof Options | undefined {
  try {
    const url = new URL(endpoint)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return 'endpoint'
  } catch { return 'endpoint' }
  if (!model.trim()) return 'model'
}
