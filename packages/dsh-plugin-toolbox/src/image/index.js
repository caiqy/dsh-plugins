// The image-gen entry keeps the volatile catalog and credential references from
// dsh-image-generation 0.1.6 (MIT), without installing another host SDK.
import z from '@deepseek-ai/schemastery'
import { API_FORMATS, GENERATORS, IMAGE_MEDIA_TYPES, validateBaseUrl } from './providers.js'
import { imageRefFromValue, outputWorkspace, saveImages } from './storage.js'
import { registerRpc } from './rpc.js'

export const name = '@caiqy/dsh-plugin-toolbox/image'
export const inject = ['tools']
export { RPC_CHANNEL } from './rpc.js'
export { API_FORMATS } from './providers.js'

const modelSchema = z.object({
  id: z.string(),
  name: z.string(),
})

const providerSchema = z.object({
  id: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  apiFormat: z.string().default('openai-images'),
  apiKeyEnv: z.string().role('credential-ref'),
  models: z.array(modelSchema).default([]),
})

/** @type {import('@deepseek-ai/schemastery').default} */
export const Config = z.object({
  providers: z.array(providerSchema).default([]).volatile(),
  enabled: z.boolean().default(true).volatile(),
  providerId: z.string().default('').volatile(),
  modelId: z.string().default('').volatile(),
  defaultSize: z.string().default('1024x1024').volatile(),
  defaultQuality: z.string().default('auto').volatile(),
})

function selection(config) {
  const read = key => typeof config[key]?.get === 'function' ? config[key].get() : config[key]
  if (read('enabled') === false || !read('providerId') || !read('modelId')) return
  const provider = read('providers')?.find(row => row.id === read('providerId'))
  if (!provider || !API_FORMATS.includes(provider.apiFormat)) return
  const model = provider.models.find(row => row.id === read('modelId'))
  if (model) return { provider, model: model.id, runtime: { defaultSize: read('defaultSize'), defaultQuality: read('defaultQuality') } }
}

async function resolveApiKey(ctx, ref, signal) {
  signal.throwIfAborted()
  // Same string brand as dsh-credentials. Never pass an arbitrary environment
  // variable name to the credential service or include its error in a result.
  if (!/^IMAGE_GEN_[A-Z0-9_]+_API_KEY$/.test(ref)) throw new Error('image_generate: invalid API key reference')
  try {
    const key = (await ctx.get('credentials')?.resolve(ref))?.value?.trim()
    if (key && /^[\x20-\x7e]+$/.test(key)) return key
  } catch {
    signal.throwIfAborted()
  }
  throw new Error('image_generate: check the provider key in 设置 → DSH 工具箱 → 生图')
}

async function resolveReferenceImages(refs, attachments, signal) {
  if (refs === undefined) return undefined
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 5) {
    throw new Error('image_generate: referenceImages must contain 1–5 complete image references; omit only for a new image')
  }
  if (attachments === undefined) throw new Error('image_generate: editing requires the DSH attachment service')
  const seen = new Set()
  const urls = []
  for (const ref of refs) {
    signal.throwIfAborted()
    const reference = imageRefFromValue(ref)
    if (seen.has(ref.attachmentId)) throw new Error('image_generate: referenceImages contains duplicate images')
    seen.add(ref.attachmentId)
    let stored
    try { stored = await attachments.readImage(reference, signal) } catch {
      signal.throwIfAborted()
      throw new Error('image_generate: reference image unavailable')
    }
    urls.push(`data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`)
  }
  return urls
}

function imageGenerateText(value) {
  const text = `Saved ${value.paths.length} image(s):\n${value.paths.map((path) => `- ${path}`).join('\n')}`
    + (value.images?.length ? `\n\nImage references (for image_generate.referenceImages): ${JSON.stringify(value.images)}` : '')
  return { type: 'text', text }
}

function imageGenerateContent(value) {
  return [
    imageGenerateText(value),
    ...(value.images ?? []).map((image) => ({ type: 'image', attachment: imageRefFromValue(image) })),
  ]
}

function truncate(text, max = 60) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const string = { type: 'string' }
const integer = { type: 'integer' }
const reference = {
  type: 'object', additionalProperties: false, required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
  properties: {
    attachmentId: string, mediaType: { type: 'string', enum: IMAGE_MEDIA_TYPES }, bytes: integer,
    width: integer, height: integer, name: string,
    originalDimensions: {
      type: 'object', additionalProperties: false, required: ['width', 'height'],
      properties: { width: integer, height: integer },
    },
  },
}
const sizes = ['1024x1024', '1024x1536', '1536x1024', 'auto']
const qualities = ['low', 'medium', 'high', 'auto']
const parameters = {
  type: 'object', additionalProperties: false, required: ['prompt'],
  properties: {
    prompt: { type: 'string', description: 'What the image should show.' },
    referenceImages: {
      type: 'array', items: reference,
      description: 'For edits, copy 1–5 complete references from read_image.image or image_generate.images in order. Omit for new images.',
    },
    size: { type: 'string', enum: sizes },
    quality: { type: 'string', enum: qualities },
  },
}
const output = {
  schema: {
    type: 'object', additionalProperties: false, required: ['paths'],
    properties: {
      paths: { type: 'array', items: string }, provider: string, model: string, format: string,
      images: { type: 'array', items: reference },
    },
  },
  render: (_args, value) => imageGenerateContent(value),
}

function createTool(ctx, current, recent, lifetime) {
  return {
    name: 'image_generate',
    description: 'Generate or edit images using the selected provider. Sends the prompt and reference images to the provider and saves results under generate/image in the local session workspace. Returns paths and available image references.',
    parameters, output,
    presentCall: args => ({ card: 'generic', title: `image_generate: ${truncate(String(args?.prompt ?? ''))}` }),
    presentResult: (_args, result) => ({ card: 'generic', content: result.content.filter(block => block.type === 'text') }),
    async execute(args, exec) {
      const signal = AbortSignal.any([exec.signal, lifetime])
      signal.throwIfAborted()
      const selected = current()
      if (!selected) throw new Error('image_generate: disabled or no model selected in 设置 → DSH 工具箱 → 生图')
      if (typeof args?.prompt !== 'string' || !args.prompt.trim()
        || Object.keys(args).some(key => !Object.hasOwn(parameters.properties, key))
        || (args.size !== undefined && !sizes.includes(args.size))
        || (args.quality !== undefined && !qualities.includes(args.quality))) {
        throw new Error('image_generate: invalid prompt or image options')
      }
      const { provider, model } = selected
      validateBaseUrl(provider.baseUrl)
      const workspace = await outputWorkspace(ctx, exec, signal)
      const attachments = ctx.get('attachments')
      const references = await resolveReferenceImages(args.referenceImages, attachments, signal)
      const apiKey = await resolveApiKey(ctx, provider.apiKeyEnv, signal)
      signal.throwIfAborted()
      if (!current()) throw new Error('image_generate: disabled')
      const images = await GENERATORS[provider.apiFormat]({ ...selected, args, signal, references, apiKey })
      signal.throwIfAborted()
      if (!current()) throw new Error('image_generate: disabled')
      const value = await saveImages(workspace, images, attachments, recent, signal)
      return { ...value, provider: provider.id, model, format: provider.apiFormat }
    },
  }
}

export function apply(ctx, config) {
  const recent = new Map()
  const controller = new AbortController()
  const current = () => controller.signal.aborted ? undefined : selection(config)
  const tool = createTool(ctx, current, recent, controller.signal)
  // Both native lookups and PTC bindings consult the live source on every step.
  ctx.effect(() => {
    const remove = ctx.tools.include({
      get: key => key === tool.name && current() ? tool : undefined,
      getAll: () => current() ? [tool] : [],
    })
    return () => { controller.abort(); recent.clear(); return remove() }
  }, 'toolbox: image_generate')
  ctx.inject(['systemPrompt'], scoped => {
    scoped.systemPrompt.section({
      name: 'tool:image-gen', order: 121,
      text: ({ scope }) => current() && ctx.tools.getRegistration(tool.name, scope) === tool
        ? 'Use image_generate to create images. Use read_image on returned paths to inspect saved originals.' : '',
    })
  })
  registerRpc(ctx, recent, controller.signal)
}
