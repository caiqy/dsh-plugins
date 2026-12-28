import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { searchOpenAI } from './openai.js'
import { defaults, invalidField, keyRef, providerId } from './settings.js'

export const name = providerId
export const inject = ['web', 'credentials']
export const Config = z.object({
  provider: z.const('openai').default('openai').volatile(),
  providers: z.object({
    openai: z.object({
      endpoint: z.string().default(defaults.endpoint).volatile(),
      model: z.string().default(defaults.model).volatile(),
    }),
  }),
})

interface Services {
  credentials: { resolve(ref: string): Promise<{ value: string } | undefined> }
  web: { registerSearchProvider(provider: {
    id: string; title: string; available(): boolean; ready(): Promise<boolean>
    search(request: Parameters<typeof searchOpenAI>[0], signal?: AbortSignal): ReturnType<typeof searchOpenAI>
  }): () => void }
}

/** Register only the provider. DSH owns tool admission, routing, merging and disposal. */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  const host = ctx as unknown as Services
  const { endpoint, model } = config.providers.openai
  const options = () => ({ endpoint: endpoint.get(), model: model.get() })
  const key = async () => {
    try { return (await host.credentials.resolve(keyRef))?.value?.trim() ?? '' }
    catch { return '' } // Never forward raw credential store errors to the model.
  }
  host.web.registerSearchProvider({
    id: providerId,
    title: 'DSH Toolbox · OpenAI Search',
    available: () => config.provider.get() === 'openai' && !invalidField(options()),
    ready: async () => Boolean(await key()),
    async search(request, signal) {
      return searchOpenAI(request, { ...options(), apiKey: await key() }, signal)
    },
  })
}
