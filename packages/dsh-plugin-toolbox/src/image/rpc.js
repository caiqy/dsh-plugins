import { isLoopback, MAX_IMAGE_BYTES } from './providers.js'
import { imageRefFromValue, readGeneratedFile } from './storage.js'

export const RPC_CHANNEL = '/image-gen'

function isLocal(req, peer) {
  if (peer?.principal?.kind !== 'owner' || !isLoopback(req.socket.remoteAddress)) return false
  const { host, origin, forwarded, 'x-forwarded-for': proxy } = req.headers
  if (!host || forwarded || proxy) return false
  const address = `${req.socket.encrypted ? 'https' : 'http'}://${host}`
  if (!URL.canParse(address)) return false
  const base = new URL(address)
  return isLoopback(base.hostname) && (!origin || origin === base.origin)
}

async function preview(ctx, method, payload, recent, signal) {
  try {
    signal.throwIfAborted()
    let data, mediaType
    if (method === 'image') {
      const ref = imageRefFromValue(payload)
      if (ref.bytes > MAX_IMAGE_BYTES) throw new Error('image too large')
      const stored = await ctx.get('attachments').readImage(ref, signal)
      mediaType = stored.ref.mediaType
      data = stored.data
    } else {
      const file = await readGeneratedFile(ctx, payload, recent, signal)
      mediaType = file.mediaType
      data = file.data
    }
    signal.throwIfAborted()
    return { ok: true, value: { mediaType, dataBase64: Buffer.from(data).toString('base64') } }
  } catch {
    return { ok: false, error: { code: 'bad-request', message: 'Image unavailable', details: {} } }
  }
}

// 0.4.0-rc.1 rpc.handle has no authority option and does not expose the socket.
// Keep the original Connection wire format on authenticated exact WebServer routes.
export function registerRpc(ctx, recent, lifetime) {
  ctx.inject(['connection', 'webServer'], scoped => {
    for (const method of ['image', 'file']) {
      scoped.effect(() => scoped.webServer.register({
        kind: 'exact', path: `${RPC_CHANNEL}/${method}`, auth: 'required',
        async handler(req, res, peer) {
          if (!isLocal(req, peer)) return res.writeHead(403).end()
          if (req.method !== 'POST') return res.writeHead(405).end()
          if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
            return res.writeHead(415).end()
          }
          const disconnect = new AbortController()
          const signal = AbortSignal.any([lifetime, disconnect.signal])
          res.once('close', () => disconnect.abort())
          try {
            const chunks = []
            let size = 0
            for await (const chunk of req) {
              size += chunk.length
              if (size > 64 * 1024) return res.writeHead(413).end()
              chunks.push(chunk)
            }
            const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (message?.type !== 'client-request' || typeof message.rpcId !== 'string' || message.method !== method) {
              return res.writeHead(400).end()
            }
            const result = await preview(ctx, method, message.payload, recent, signal)
            if (res.destroyed) return
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ type: 'server-response', rpcId: message.rpcId, result }))
          } catch {
            if (!res.destroyed && !res.headersSent) res.writeHead(400).end()
          }
        },
      }), `toolbox: ${RPC_CHANNEL}/${method}`)
    }
  })
}
