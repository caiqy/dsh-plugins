import { randomBytes } from 'node:crypto'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { IMAGE_MEDIA_TYPES, MAX_IMAGE_BYTES, sniffImageMediaType } from './providers.js'

const MEDIA_TYPE_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
const outputDir = 'generate/image'
// Match filenames produced here and by 0.1.6, never an arbitrary image path.
const generated = /^generate\/image\/image-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-z0-9]{1,24}-\d+\.(?:png|jpg|webp|gif)$/

export function imageRefFromValue(image) {
  if (!image || typeof image.attachmentId !== 'string' || !image.attachmentId
    || !IMAGE_MEDIA_TYPES.includes(image.mediaType)
    || ![image.bytes, image.width, image.height].every(n => Number.isSafeInteger(n) && n > 0)
    || (image.name !== undefined && typeof image.name !== 'string')) {
    throw new Error('image_generate: invalid image reference; copy a complete reference from read_image')
  }
  return {
    attachmentId: image.attachmentId,
    mediaType: image.mediaType,
    bytes: image.bytes,
    width: image.width,
    height: image.height,
    ...image.name === undefined ? {} : { name: image.name },
    ...image.originalDimensions === undefined ? {} : { originalDimensions: image.originalDimensions },
  }
}

// Check both path entries and canonical targets. The backend owns the final
// create-if-absent operation, permission enforcement and atomic publication.
async function imageTarget(fs, cwd, path, signal) {
  signal.throwIfAborted()
  for (const dir of ['generate', outputDir]) {
    const info = await fs.lstat(dir, { cwd }, signal)
    if (info && info.type !== 'directory') throw new Error('image_generate: unsafe output directory')
  }
  const root = await fs.resolve(cwd, { signal })
  const target = await fs.resolve(path, { cwd, signal })
  if (!fs.contains(root, target) || relative(fs.processPath(root), fs.processPath(target)) !== join(path)) {
    throw new Error('image_generate: unsafe output path')
  }
  return target
}

export async function outputWorkspace(ctx, exec, signal) {
  const session = exec.agent?.session
  const fs = ctx.get('fs')
  if (!session || exec.host || !fs?.writeBytes) throw new Error('image_generate: local session filesystem required')
  const working = ctx.get('workingDirectory')
  const cwd = working ? await working.ensure(exec.agent, signal) : session.header.cwd
  if (!cwd || !isAbsolute(cwd)) throw new Error('image_generate: missing session directory')
  const policy = ctx.get('sandboxPolicy')?.resolve({ session, parent: exec.parent?.token })
  if (policy?.mode === 'read-only' || (fs.sandboxMode !== undefined && !policy)) {
    throw new Error('image_generate: no workspace write permission')
  }
  return { cwd, fs, policy }
}

export async function saveImages(workspace, images, attachments, recent, signal) {
  const { fs, cwd, policy } = workspace
  const refs = []
  const paths = []
  for (const [index, image] of images.entries()) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const name = `image-${stamp}-${randomBytes(8).toString('hex')}-${index}.${MEDIA_TYPE_EXTENSIONS[image.mime]}`
    const path = `${outputDir}/${name}`
    const target = await imageTarget(fs, cwd, path, signal)
    signal.throwIfAborted()
    await fs.writeBytes(target, image.data, { kind: 'createIfAbsent' }, signal, policy)
    paths.push(path)
    recent.set(path, cwd)
    if (recent.size > 512) recent.delete(recent.keys().next().value)
    signal.throwIfAborted()
    if (attachments) {
      try {
        const ref = await attachments.saveImage({ data: image.data, mediaType: image.mime, name })
        refs.push(imageRefFromValue(ref))
      } catch {
        // The original file survived. Never shift attachments onto the wrong paths.
        refs.push(null)
      }
      signal.throwIfAborted()
    }
  }
  return { paths, ...refs.length && refs.every(Boolean) ? { images: refs } : {} }
}

function knownDirectory(ctx, cwd) {
  const registry = ctx.get('workspaceRegistry')
  return registry?.list().some(space => {
    const main = registry.environments?.mainDirectory(space.defaultEnvironmentId)
    return (main && resolve(main) === cwd)
      || space.getSessionHeaders().some(header => header.cwd && resolve(header.cwd) === cwd)
  })
}

export async function readGeneratedFile(ctx, payload, recent, signal) {
  const path = payload.path?.replaceAll('\\', '/')
  if (!generated.test(path)) throw new Error('invalid path')
  const root = recent.get(path)
  const cwd = payload.cwd || root
  if (!cwd || !isAbsolute(cwd) || (cwd !== root && !knownDirectory(ctx, resolve(cwd)))) throw new Error('unknown workspace')
  const fs = ctx.get('fs')
  const target = await imageTarget(fs, cwd, path, signal)
  if ((await fs.lstat(path, { cwd }, signal))?.type !== 'file') throw new Error('invalid file')
  const data = Buffer.from(await fs.readBytes(target, signal, MAX_IMAGE_BYTES))
  return { data, mediaType: sniffImageMediaType(data) }
}
