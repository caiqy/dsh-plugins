// Shared by the browser settings, native/PTC tool descriptions and request adapters.
const standard = ['1024x1024', '1536x1024', '1024x1536']
const wide = ['1920x1080', '1080x1920', '2048x2048']
const uhd = ['3840x2160', '2160x3840']
const common = ['1:1', '16:9', '9:16', '4:3', '3:4']
const photo = [...common, '3:2', '2:3', '21:9']
const gemini = [...photo, '4:5', '5:4']
const grok = [...photo, '2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20', '5:2']
const normalQuality = ['auto', 'low', 'medium', 'high']

// Model IDs may include a namespace or a dated snapshot. Never interpolate
// configured names, endpoints or free-form model IDs into the system prompt.
export function imageProfile(format, model, baseUrl = '') {
  const id = model.toLowerCase().split('/').pop().replace(/-\d{4}-\d{2}-\d{2}$/, '')
  const gptImage = id.startsWith('gpt-image-') || id === 'chatgpt-image-latest'
  const base = { kind: 'pixels', label: 'Images', examples: standard, ratios: [], maxTier: 0, qualities: normalQuality,
    grid16: false, custom: false, small: false, gptImage,
    nativeGpt: gptImage && /^https:\/\/api\.openai\.com(?::443)?(?:\/|$)/i.test(baseUrl) }
  if (format === 'openai-chat-image') return { ...base, kind: 'hint', label: 'Chat' }
  if (format === 'xai-images') {
    return { ...base, kind: 'grok', label: 'xAI', ratios: grok, maxTier: 2, examples: [...standard, ...wide] }
  }
  if (format === 'gemini-image') {
    if (/imagen/i.test(id)) {
      const large = /^imagen-4(?:\.0)?-(?:ultra-)?generate(?:-|$)/.test(id)
      const examples = ['1024x1024', '1408x768', '768x1408', '1280x896', '896x1280']
      return { ...base, kind: 'imagen', label: 'Imagen', ratios: common, maxTier: large ? 2 : 1,
        examples: large ? [...examples, '2048x2048', '2816x1536', '1536x2816'] : examples }
    }
    const flash = /^gemini-3\.1-flash-image(?:-|$)/.test(id)
    const lite = /^gemini-3\.1-flash-lite-image(?:-|$)/.test(id)
    const custom = /^gemini-nano-banana-3(?:-|$)/.test(id)
    const large = flash || custom || /^gemini-(?:nano-banana-2\.1|3(?:\.0)?-pro-image)(?:-|$)/.test(id)
    const small = flash || lite
    const examples = small ? ['512x512', ...standard] : standard
    return { ...base, kind: 'gemini', label: custom ? 'Nano Banana 3' : 'Gemini', custom, small, maxTier: large ? 4 : 1,
      ratios: large || lite ? [...gemini, '1:4', '4:1', '1:8', '8:1'] : gemini,
      examples: large ? [...examples, ...wide, ...uhd, '4096x4096'] : [...examples, '1376x768', '768x1376'] }
  }
  if (/^gpt-image-2(?:\.[56]-(?:sunburst|flare))?$/.test(id)) {
    return { ...base, grid16: true, label: 'GPT Image 2', examples: [...standard, '1536x864', '2048x2048', '2560x1440', ...uhd],
      qualities: id === 'gpt-image-2' ? normalQuality : [...normalQuality, 'xhigh', 'max'] }
  }
  if (/^gpt-image-1(?:\.5|-mini)?$/.test(id) || id === 'chatgpt-image-latest') return { ...base, label: 'GPT Image 1' }
  if (id === 'dall-e-2') return { ...base, label: 'DALL·E 2', examples: ['1024x1024', '512x512', '256x256'] }
  if (id === 'dall-e-3') return { ...base, label: 'DALL·E 3', examples: ['1024x1024', '1792x1024', '1024x1792'] }
  return { ...base, examples: [...standard, ...wide, ...uhd] }
}

export function sizeGuide(profile, zh = false) {
  const t = (cn, en) => zh ? cn : en
  if (profile.kind === 'hint') return t('仅在提示词中建议尺寸，不保证输出像素。', 'Prompt hint only; no pixel guarantee.')
  if (profile.custom) return t('约 26 万–419 万像素、比例 1:8 至 8:1 时按像素提交；更大尺寸按比例和档位请求，最高 4K。',
    'Exact request for 262144-4194304 pixels, ratio 1:8 to 8:1; larger sizes use ratio + tier up to 4K.')
  if (profile.kind !== 'pixels') {
    const tiers = (profile.small ? '512/' : '') + (profile.maxTier === 4 ? '1K/2K/4K' : profile.maxTier === 2 ? '1K/2K' : '1K')
    return t(`按比例和 ${tiers} 档请求，不保证精确像素。`, `Ratio + ${tiers} tier, not exact pixels.`)
  }
  if (profile.grid16) {
    return t('官方要求宽高为 16 的倍数、最长边 ≤ 3840、长宽比 ≤ 3，总像素 655360–8294400。',
      'Official: multiples of 16, edges <=3840, ratio <=3:1, 655360-8294400 pixels.')
  }
  return t('按像素提交，可用尺寸以模型和网关为准。', 'Pixels passed through; model/gateway limits apply.')
}

// Imagen's documented output dimensions are rounded to a different grid
// than their nominal aspect ratios. Match these before testing custom ratios.
const imagenGrid = new Map([['1408x768', '16:9'], ['768x1408', '9:16'], ['1280x896', '4:3'], ['896x1280', '3:4']])

/** Parse the single size field before reading credentials or sending a paid request. */
export function resolveSize(profile, raw, zh = false) {
  const t = (cn, en) => zh ? cn : en
  const input = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (input === 'auto') return { size: 'auto', request: 'auto' }
  const match = /^([1-9]\d{0,4})\s*[x×]\s*([1-9]\d{0,4})$/.exec(input)
  if (!match) throw new Error(t('请填写宽x高（正整数，如 1024x1024）或 auto。', 'Use WIDTHxHEIGHT (positive integers, e.g. 1024x1024) or auto.'))
  const w = Number(match[1]), h = Number(match[2])
  const size = `${w}x${h}`
  if (profile.kind === 'pixels') {
    // Compatible gateways may expose different limits under the same model ID.
    if (profile.nativeGpt && profile.grid16 && (w % 16 || h % 16 || Math.max(w, h) > 3840
      || Math.max(w, h) > 3 * Math.min(w, h) || w * h < 655360 || w * h > 8294400)) {
      throw new Error(sizeGuide(profile, zh))
    }
    return { size, request: size }
  }
  if (profile.kind === 'hint') return { size, request: `${size} (${t('提示词', 'prompt hint')})` }

  const area = w * h
  if (profile.custom && area <= 2048 ** 2) {
    if (area < 512 ** 2 || Math.max(w, h) > 8 * Math.min(w, h)) throw new Error(sizeGuide(profile, zh))
    return { size, request: size, imageSize: size }
  }
  // Gemini presets scale by area: 2048x512 is 1K; 8192x2048 is 4K.
  // Include the original 1536x1024 preset in 1K for existing configurations.
  const edge = Math.max(w, h)
  const tier = profile.kind === 'gemini'
    ? area <= 1536 * 1024 ? 1 : area <= 3072 * 2048 ? 2 : 4
    : edge <= 1536 ? 1 : edge <= 3072 ? 2 : 4
  if (area > 4096 ** 2 || tier > profile.maxTier) {
    throw new Error(t(`当前适配最高 ${profile.maxTier}K，请减小尺寸或使用 auto。`,
      `This adapter supports up to ${profile.maxTier}K. Use a smaller size or auto.`))
  }
  const native = profile.kind === 'imagen' && imagenGrid.get(`${w / tier}x${h / tier}`)
  // Allow minor rounding (e.g. Gemini 1376x768); never crop or default to square.
  const aspectRatio = native || profile.ratios.find(ratio => {
    const [x, y] = ratio.split(':').map(Number)
    return Math.abs(w * y / (h * x) - 1) <= 0.02
  })
  if (!aspectRatio) throw new Error(t('请使用以下比例或 auto：', 'Use auto or one of these ratios: ') + profile.ratios.join(', '))
  const resolution = profile.small && area <= 512 ** 2 ? '512' : `${tier}K`
  return { size, aspectRatio, tier: resolution, request: `${size} → ${aspectRatio} / ${resolution}` }
}
