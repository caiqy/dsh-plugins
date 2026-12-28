// Adapted from dsh-image-generation 0.1.6 (MIT).
import { get } from 'node:https'
import { lookup } from 'node:dns'
import { isIP } from 'node:net'

export const API_FORMATS = Object.freeze([
  'openai-images',
  'xai-images',
  'gemini-image',
  'openai-chat-image',
])

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const USER_AGENT = 'dsh-plugin-toolbox/image'
const DEFAULT_SIZE = '1024x1024'
const DEFAULT_QUALITY = 'auto'

const SIZE_TO_ASPECT = {
  '1024x1024': '1:1',
  '1024x1536': '2:3',
  '1536x1024': '3:2',
  auto: 'auto',
}

const GROK_QUALITY = {
  low: 'low',
  medium: 'medium',
  high: 'medium',
  auto: undefined,
}

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_RESPONSE_BYTES = 48 * 1024 * 1024
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

function trimSlash(url) {
  return String(url ?? '').trim().replace(/\/+$/, '')
}

function joinEndpoint(base, suffix) {
  const b = trimSlash(base)
  if (!b) throw new Error('image_generate: provider has no Base URL')
  if (b.endsWith(suffix)) return b
  return `${b}${suffix}`
}

export function sniffImageMediaType(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  const gifHeader = data.length >= 6 ? data.toString('latin1', 0, 6) : ''
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') return 'image/gif'
  if (data.subarray(0, PNG.length).equals(PNG)) return 'image/png'
  throw new Error('image_generate: not a supported image')
}

export function isLoopback(host) {
  return host === 'localhost' || host === '[::1]' || host === '::1'
    || /^(?:::ffff:)?127\.\d+\.\d+\.\d+$/.test(host)
}

export function validateBaseUrl(raw) {
  const url = URL.canParse(raw) ? new URL(raw) : undefined
  if (!url || url.username || url.password || url.search || url.hash
    || !(url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname)))) {
    throw new Error('image_generate: use HTTPS or a loopback HTTP gateway without credentials, query or fragment')
  }
}

async function boundedBytes(stream, max, signal) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    signal.throwIfAborted()
    size += chunk.byteLength
    if (size > max) throw new Error('image_generate: response too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

// Only the configured origin can be a local gateway. For external CDN URLs
// check the address actually used by TLS; never forward headers or follow redirects.
function publicLookup(host, _options, done) {
  lookup(host, { family: 4 }, (error, ip) => {
    if (error) return done(error)
    const [a, b] = ip.split('.').map(Number)
    if ([0, 10, 127].includes(a) || a >= 224 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))) {
      return done(new Error('non-public download address'))
    }
    done(null, ip, 4)
  })
}

async function download(raw, base, signal) {
  const url = new URL(raw)
  if (url.username || url.password) throw new Error('unexpected download credentials')
  if (url.origin === new URL(base).origin) {
    const response = await fetch(url, { signal, redirect: 'error' })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('download failed')
    }
    return boundedBytes(response.body, MAX_IMAGE_BYTES, signal)
  }
  if (url.protocol !== 'https:' || url.port || isIP(url.hostname) || url.hostname.startsWith('[')) {
    throw new Error('invalid external download URL')
  }
  const response = await new Promise((resolve, reject) => {
    get(url, { agent: false, lookup: publicLookup, family: 4, signal }, resolve).on('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new Error('download failed')
  }
  return boundedBytes(response, MAX_IMAGE_BYTES, signal)
}

function decodeDataUrl(value) {
  const match = String(value).match(/^data:([^;,]+);base64,(.+)$/s)
  if (!match) return null
  return { mime: match[1], data: Buffer.from(match[2], 'base64') }
}

function pushImage(out, data) {
  if (data?.length) out.push({ data })
}

function collectOpenAiImages(payload, out) {
  const entries = Array.isArray(payload?.data) ? payload.data : []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    if (typeof entry.b64_json === 'string' && entry.b64_json.length > 0) {
      pushImage(out, Buffer.from(entry.b64_json, 'base64'))
      continue
    }
    if (typeof entry.url === 'string' && entry.url.length > 0) {
      out.push({ url: entry.url })
    }
  }
}

function collectGeminiImages(payload, out) {
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : []
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      const inline = part?.inlineData ?? part?.inline_data
      if (inline && typeof inline.data === 'string' && inline.data.length > 0) {
        pushImage(out, Buffer.from(inline.data, 'base64'))
      }
    }
  }
  const predictions = Array.isArray(payload?.predictions) ? payload.predictions : []
  for (const prediction of predictions) {
    const b64 = prediction?.bytesBase64Encoded ?? prediction?.bytes_base64_encoded
    if (typeof b64 === 'string' && b64.length > 0) {
      pushImage(out, Buffer.from(b64, 'base64'))
    }
  }
}

function collectChatImages(payload, out) {
  const choices = Array.isArray(payload?.choices) ? payload.choices : []
  for (const choice of choices) {
    const message = choice?.message ?? {}
    const images = Array.isArray(message.images) ? message.images : []
    for (const image of images) {
      const url = image?.image_url?.url ?? image?.url
      if (typeof url !== 'string' || url.length === 0) continue
      const decoded = decodeDataUrl(url)
      if (decoded) pushImage(out, decoded.data)
      else out.push({ url })
    }
    const content = message.content
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'image_url' && typeof part?.image_url?.url === 'string') {
          const decoded = decodeDataUrl(part.image_url.url)
          if (decoded) pushImage(out, decoded.data)
          else out.push({ url: part.image_url.url })
        } else if (typeof part?.inline_data?.data === 'string') {
          pushImage(out, Buffer.from(part.inline_data.data, 'base64'))
        }
      }
    } else if (typeof content === 'string') {
      const match = content.match(/data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/)
      if (match) pushImage(out, Buffer.from(match[2].replace(/\s+/g, ''), 'base64'))
    }
  }
}

async function materializeImages(raw, signal, base) {
  if (!raw.length || raw.length > 10) throw new Error('image_generate: expected 1–10 images in the response')
  const images = []
  let total = 0
  for (const item of raw) {
    signal.throwIfAborted()
    let data = item.data ?? decodeDataUrl(item.url)?.data
    if (!data) {
      try { data = await download(item.url, base, signal) } catch {
        signal.throwIfAborted()
        throw new Error('image_generate: could not download image')
      }
    }
    total += data.length
    if (data.length > MAX_IMAGE_BYTES || total > MAX_RESPONSE_BYTES) throw new Error('image_generate: image too large')
    images.push({ data, mime: sniffImageMediaType(data) })
  }
  return images
}

async function postJson(url, { apiKey, body, signal, googleHost }) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': USER_AGENT,
  }
  if (googleHost) headers['x-goog-api-key'] = apiKey
  else headers.authorization = `Bearer ${apiKey}`
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify(body),
      signal,
    })
    signal.throwIfAborted()
  } catch {
    signal.throwIfAborted()
    throw new Error('image_generate: provider request failed')
  }
  let text
  try {
    text = (await boundedBytes(response.body, response.ok ? MAX_RESPONSE_BYTES : 64 * 1024, signal)).toString('utf8')
    if (response.ok) return JSON.parse(text)
  } catch {
    signal.throwIfAborted()
    throw new Error(`image_generate: invalid response (HTTP ${response.status})`)
  }
  // Never echo provider payloads, request headers, raw URLs or transport errors.
  const error = new Error(`image_generate: provider error (HTTP ${response.status})`)
  error.unsupportedFormat = [400, 422].includes(response.status) && /response_format/i.test(text)
  throw error
}

function sizeOf(args, runtime) {
  return args.size ?? runtime.defaultSize ?? DEFAULT_SIZE
}

function qualityOf(args, runtime) {
  return args.quality ?? runtime.defaultQuality ?? DEFAULT_QUALITY
}

function geminiAspect(size) {
  const aspect = SIZE_TO_ASPECT[size] ?? '1:1'
  return aspect === 'auto' ? '1:1' : aspect
}

function isImagenModel(model) {
  return /imagen/i.test(model)
}

function geminiUrl(baseUrl, model, verb) {
  const b = trimSlash(baseUrl)
  const id = model.startsWith('models/') ? model.slice('models/'.length) : model
  return `${b}/models/${encodeURIComponent(id)}:${verb}`
}

async function generateOpenAiImages({ provider, model, args, runtime, apiKey, signal, references }) {
  const size = sizeOf(args, runtime)
  const quality = qualityOf(args, runtime)
  const editing = references !== undefined
  const url = joinEndpoint(provider.baseUrl, editing ? '/images/edits' : '/images/generations')
  const body = {
    model,
    prompt: args.prompt.trim(),
    n: 1,
    ...size === 'auto' ? {} : { size },
    ...quality === 'auto' ? {} : { quality },
    response_format: 'b64_json',
    ...editing ? { images: references.map((image_url) => ({ image_url })) } : {},
  }
  let payload
  try {
    payload = await postJson(url, { apiKey, body, signal })
  } catch (error) {
    if (!error.unsupportedFormat) throw error
    signal.throwIfAborted()
    const { response_format: _omit, ...rest } = body
    payload = await postJson(url, { apiKey, body: rest, signal })
  }
  const raw = []
  collectOpenAiImages(payload, raw)
  return materializeImages(raw, signal, provider.baseUrl)
}

async function generateXaiImages({ provider, model, args, runtime, apiKey, signal, references }) {
  const size = sizeOf(args, runtime)
  const quality = GROK_QUALITY[qualityOf(args, runtime)]
  const editing = references !== undefined
  const url = joinEndpoint(provider.baseUrl, editing ? '/images/edits' : '/images/generations')
  const body = {
    model,
    prompt: args.prompt.trim(),
    response_format: 'b64_json',
    ...size === undefined ? {} : { aspect_ratio: SIZE_TO_ASPECT[size] ?? '1:1' },
    ...quality === undefined ? {} : { quality },
    ...editing
      ? references.length === 1
        ? { image: { type: 'image_url', url: references[0] } }
        : { images: references.map((url) => ({ type: 'image_url', url })) }
      : {},
  }
  const payload = await postJson(url, { apiKey, body, signal })
  const raw = []
  collectOpenAiImages(payload, raw)
  return materializeImages(raw, signal, provider.baseUrl)
}

async function generateGeminiImage({ provider, model, args, runtime, apiKey, signal, references }) {
  const size = sizeOf(args, runtime)
  const googleHost = new URL(provider.baseUrl).hostname === 'generativelanguage.googleapis.com'
  if (isImagenModel(model)) {
    if (references) throw new Error('image_generate: Imagen predict does not accept reference images')
    const url = geminiUrl(provider.baseUrl, model, 'predict')
    const payload = await postJson(url, {
      apiKey,
      googleHost,
      signal,
      body: {
        instances: [{ prompt: args.prompt.trim() }],
        parameters: {
          sampleCount: 1,
          aspectRatio: geminiAspect(size),
        },
      },
    })
    const raw = []
    collectGeminiImages(payload, raw)
    return materializeImages(raw, signal, provider.baseUrl)
  }
  const parts = [{ text: args.prompt.trim() }]
  if (references) {
    for (const dataUrl of references) {
      const decoded = decodeDataUrl(dataUrl)
      if (!decoded) continue
      parts.push({ inline_data: { mime_type: decoded.mime, data: decoded.data.toString('base64') } })
    }
  }
  const url = geminiUrl(provider.baseUrl, model, 'generateContent')
  const payload = await postJson(url, {
    apiKey,
    googleHost,
    signal,
    body: {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: geminiAspect(size) },
      },
    },
  })
  const raw = []
  collectGeminiImages(payload, raw)
  if (raw.length === 0) collectChatImages(payload, raw)
  return materializeImages(raw, signal, provider.baseUrl)
}

async function generateChatImage({ provider, model, args, runtime, apiKey, signal, references }) {
  const url = joinEndpoint(provider.baseUrl, '/chat/completions')
  let content
  if (references === undefined) content = args.prompt.trim()
  else {
    content = [{ type: 'text', text: args.prompt.trim() }]
    for (const image_url of references) content.push({ type: 'image_url', image_url: { url: image_url } })
  }
  const payload = await postJson(url, {
    apiKey,
    signal,
    body: {
      model,
      messages: [{ role: 'user', content }],
      max_tokens: 4096,
    },
  })
  const raw = []
  collectChatImages(payload, raw)
  collectOpenAiImages(payload, raw)
  collectGeminiImages(payload, raw)
  return materializeImages(raw, signal, provider.baseUrl)
}

export const GENERATORS = {
  'openai-images': generateOpenAiImages,
  'xai-images': generateXaiImages,
  'gemini-image': generateGeminiImage,
  'openai-chat-image': generateChatImage,
}
