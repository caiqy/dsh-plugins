import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { requestRestart, restartRoot, getRestartStatus } from './restart.js'
import { defaultRetries, retryChoices } from './ptc-guard.js'
import { installSessionRead } from './session-read.js'
import { installPtc, loopApi, type GuardMode } from './ptc-stream.js'

export const name = 'toolbox'

type RetryLimit = typeof retryChoices[number]

export const Config: z<
  { sessionRead?: boolean; ptcGuard?: GuardMode; ptcMaxRetries?: RetryLimit; ptcPrompt?: boolean; allowForceRestart?: boolean },
  { sessionRead: Volatile<boolean>; ptcGuard: Volatile<GuardMode>; ptcMaxRetries: Volatile<RetryLimit>; ptcPrompt: Volatile<boolean>; allowForceRestart: Volatile<boolean> }
> = z.object({
  sessionRead: z.boolean().default(false).volatile(),
  // Old trial profiles may still store observe. Like off, it never wraps a stream.
  ptcGuard: z.union([z.const('off'), z.const('observe'), z.const('stop'), z.const('retry')]).default('off').volatile(),
  ptcMaxRetries: z.union(retryChoices.map(value => z.const(value))).default(defaultRetries).volatile(),
  ptcPrompt: z.boolean().default(false).volatile(),
  allowForceRestart: z.boolean().default(false).volatile(),
})

export { initiateRestart, getDesktopProcessInfo } from './restart.js'

interface ConnectionService {
  fetch?: {
    register: (route: {
      path: string
      methods: string[]
      requestBody: 'buffered'
      fetch: (request: Request) => Promise<Response>
    }) => () => void
  }
}

/** Host settings update the stable reference without restarting this fiber. */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  const profile = ctx.get('profileContext') as { dir: string; installAnchor: string } | undefined
  const root = restartRoot(profile?.dir)
  installSessionRead(ctx, () => config.sessionRead.get())
  installPtc(ctx, () => config.ptcGuard.get(), () => config.ptcPrompt.get(), loopApi(profile?.installAnchor),
    () => config.ptcMaxRetries.get())

  // Register the restart API endpoint once the connection service becomes available
  ctx.inject?.(['connection'], (connCtx: Context) => {
    const connection = (connCtx as any).connection as ConnectionService | undefined
    if (connection?.fetch?.register) {
      connCtx.effect(() => connection.fetch!.register({
        path: '/api/toolbox/restart/status',
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
          const id = new URL(request.url).searchParams.get('restartId')
          if (!id) return Response.json({ ok: false }, { status: 400 })
          const restart = await getRestartStatus(root, id)
          return Response.json({ restart }, { headers: { 'cache-control': 'no-store' } })
        },
      }), 'toolbox: restart result')
      connCtx.effect(() => {
        return connection.fetch!.register({
          path: '/api/toolbox/restart',
          methods: ['POST'],
          requestBody: 'buffered',
          async fetch(request: Request): Promise<Response> {
            // A request can opt out, never override the saved safety setting.
            const body = await request.json().catch(() => null)
            if (typeof body?.allowForce !== 'boolean') return Response.json({ ok: false }, { status: 400 })
            const allowForce = config.allowForceRestart.get() && body?.allowForce === true
            const result = await requestRestart(root, allowForce)
            return Response.json(result, { status: 'busy' in result ? 409 : 200 })
          },
        })
      }, 'toolbox: restart API endpoint')
    }
  })
}
