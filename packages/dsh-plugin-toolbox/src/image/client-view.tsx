import { useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

const namespace = 'dsh-toolbox.image'
const en = {
  title: 'Generate image', running: 'Generating…', failed: 'Image generation failed',
  open: 'View image', close: 'Close', retry: 'Image unavailable. Retry', loading: 'Loading image…',
}
const zh = {
  title: '生成图片', running: '正在生成…', failed: '图片生成失败',
  open: '查看图片', close: '关闭', retry: '图片加载失败，点击重试', loading: '正在加载图片…',
}

type Attachment = { attachmentId: string; name?: string }
type Image = { attachment: Attachment } | { path: string }
type Part = { type: string; text?: string; attachment?: Attachment }
interface ToolOwner {
  phase: 'preparing' | 'start' | 'result'
  block: {
    argsRaw?: string
    call?: { argsRaw?: string } | null
    isError?: boolean
    content?: Part[]
  }
  cwd?: string
  loadImage?: (ref: Attachment) => Promise<string>
}
interface Rpc {
  call(channel: string, endpoint: string, payload: unknown): Promise<
    { ok: true; value: { mediaType: string; dataBase64: string } } | { ok: false }
  >
}
type ViewProps = ToolOwner & PropsLocale<typeof namespace> & { rpc?: Rpc }

// The toolbox SDK doesn't own the session tool slot. Mirror the consumed 0.4 fields.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'tool.call.toolview': { kind: 'keyed'; scope: 'session'; owner: ToolOwner }
  }
  interface LocaleNamespaceMap { 'dsh-toolbox.image': keyof typeof en }
}

const generated = /^generate\/image\/image-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-z0-9]{1,24}-\d+\.(?:png|jpg|webp|gif)$/

export function imageResult(content: Part[] = []) {
  // Keep the tool's machine-readable reference appendix out of the fallback and error UI too.
  const text = content.flatMap(part => part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [])
    .join('\n').split(/^Image references [(]for image_generate[.]referenceImages[)]:/m, 1)[0].trim()
  const images: Image[] = content.flatMap(part => part?.type === 'image' && part.attachment?.attachmentId
    ? [{ attachment: part.attachment }] : [])
  const paths = text.split('\n').flatMap(line => {
    const match = /^\s*-\s+(.+?)\s*$/.exec(line)
    const path = match?.[1].replaceAll('\\', '/')
    return path && generated.test(path) ? [path] : []
  })
  if (!images.length) images.push(...paths.map(path => ({ path })))
  return { images, text, paths }
}

export async function loadPreview(image: Image, { loadImage, rpc, cwd }: Pick<ViewProps, 'loadImage' | 'rpc' | 'cwd'>) {
  // Never retry a rejected session-authorized attachment through the legacy channel.
  if ('attachment' in image && loadImage) return loadImage(image.attachment)
  if (!rpc) throw new Error('Missing image loader')
  const response = 'attachment' in image
    ? await rpc.call('/image-gen', 'image', image.attachment)
    : await rpc.call('/image-gen', 'file', { path: image.path, cwd: cwd || '' })
  if (!response.ok || !/^image\/(png|jpeg|gif|webp)$/.test(response.value.mediaType) || !response.value.dataBase64) {
    throw new Error('Image unavailable')
  }
  return `data:${response.value.mediaType};base64,${response.value.dataBase64}`
}

function Thumbnail({ image, loadImage, rpc, cwd, t, alt }: Pick<ViewProps, 'loadImage' | 'rpc' | 'cwd' | 't'> & { image: Image; alt: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState<string | null>()
  const [attempt, setAttempt] = useState(0)
  const attachment = 'attachment' in image ? image.attachment : undefined
  const path = 'path' in image ? image.path : undefined
  useEffect(() => {
    let active = true
    setUrl(undefined)
    const source = attachment ? { attachment } : { path: path! }
    void loadPreview(source, { loadImage, rpc, cwd }).then(
      src => { if (active) setUrl(src || null) },
      () => { if (active) setUrl(null) },
    )
    return () => { active = false }
  }, [attachment, path, loadImage, rpc, cwd, attempt])

  if (url === null) return <span role="alert"><button type="button" onClick={() => setAttempt(n => n + 1)}>{t('retry')}</button></span>
  if (!url) return <span role="status">{t('loading')}</span>
  return <>
    <button type="button" aria-label={t('open') + ': ' + alt} aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}
      style={{ width: 240, maxWidth: '100%', padding: 0, cursor: 'zoom-in', overflow: 'hidden', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)' }}>
      <img src={url} alt={alt} onError={() => setUrl(null)} style={{ width: '100%', display: 'block' }} />
    </button>
    <dialog ref={dialog} aria-label={t('open')} onClick={event => {
      if (event.target === event.currentTarget) event.currentTarget.close()
    }} style={{ margin: 'auto', padding: 0, border: 0, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)' }}>
      <img src={url} alt={alt} style={{ display: 'block', maxWidth: '92vw', maxHeight: '88vh', objectFit: 'contain' }} />
      <button type="button" onClick={() => dialog.current?.close()} style={{
        position: 'absolute', top: 8, right: 8, minHeight: 36, padding: '0 12px', borderRadius: 8, cursor: 'pointer',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
      }}>{t('close')}</button>
    </dialog>
  </>
}

function promptTitle(raw = '') {
  try {
    const prompt = JSON.parse(raw)?.prompt
    return typeof prompt === 'string' ? prompt.split('\n', 1)[0] : ''
  } catch { return '' }
}

function ImageToolView({ phase, block, t, loadImage, rpc, cwd }: ViewProps) {
  const settled = phase === 'result'
  const prompt = promptTitle(settled ? block.call?.argsRaw : block.argsRaw)
  const { images, text, paths } = imageResult(settled ? block.content : [])
  return <div style={{ display: 'grid', gap: 8, fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' }}>
    <div style={{ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>
      {t('title')}{prompt && ' · ' + prompt}
    </div>
    {!settled ? <span role="status">{t('running')}</span>
      : block.isError ? <span role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{text.split('\n', 1)[0] || t('failed')}</span>
      : images.length ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'start' }}>
        {images.map((image, i) => <Thumbnail key={('attachment' in image ? image.attachment.attachmentId : image.path) + ':' + i}
          image={image} t={t} alt={(prompt || t('title')) + ' ' + (i + 1)} loadImage={loadImage} rpc={rpc} cwd={cwd} />)}
      </div> : <span style={{ whiteSpace: 'pre-wrap' }}>{text}</span>}
    {paths.map(path => <code key={path} style={{ userSelect: 'text', whiteSpace: 'normal' }}>{path}</code>)}
  </div>
}

export function installImageView(ctx: Context) {
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'toolbox: image preview')
  const rpc: Rpc | undefined = ctx.get('connection')?.rpc
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'image_generate', locale: namespace, inject: () => ({ rpc }),
  }, ImageToolView))
}
