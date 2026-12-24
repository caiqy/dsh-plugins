import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { ArgumentGuard, type Hit } from './ptc-guard.js'

export type GuardMode = 'off' | 'observe' | 'stop' | 'retry'

const failureCode = 'TOOLBOX_PTC_REPETITION'
const guidance = [
  'For run_code, write description once as a short action summary in one language (5–10 words, or about 20 Chinese characters).',
  'Close the string immediately. Do not repeat, translate, explain, or append self-checks.',
  'If justification is required, give one concise reason in the user’s language. Keep all program text in code.',
].join(' ')

// The workspace SDK predates these host events. Keep the consumed contract local.
interface Position { signal: AbortSignal; turn: number; step: number; agent: { session: { id: string } } }
interface Owner { sessionId: string; turn: number; step: number; pending: boolean }
interface Request { signal?: AbortSignal; sessionId?: string; tools?: { name: string }[] }
interface Chunk { type: string; index?: number; id?: string; name?: string; argumentsDelta?: string; reason?: unknown }
type Stream = AsyncIterable<Chunk>
interface Hooks {
  on(name: 'agent/request', fn: (position: Position, next: () => unknown) => unknown): void
  on(name: 'agent/request-error', fn: (event: Position & { failure: { code: string } }, next: () => unknown) => unknown): void
  on(name: 'llm/stream', fn: (request: Request, next: () => Stream) => Stream): void
}
interface PromptHost {
  tools: { get(name: string, scope?: unknown): unknown }
  systemPrompt: { section(section: { name: string; order: number; text(context: { scope?: unknown }): string }): unknown }
}

// Resolve from the loop, not a plugin dependency: the marker lives in a module-local WeakSet.
export function loopIdentity(installAnchor?: string): ((request: Request) => boolean) | undefined {
  if (!installAnchor) return
  try {
    const loop = createRequire(installAnchor).resolve('@deepseek-ai/dsh-agent-loop')
    const { isAgentLoopRequest } = createRequire(loop)('@deepseek-ai/dsh-llm')
    if (typeof isAgentLoopRequest === 'function') return isAgentLoopRequest
  } catch { /* Missing host identity API: never infer ownership from the signal alone. */ }
}

interface Block { id?: string; named: boolean; parser: ArgumentGuard; pending: string }
function inspectDelta(blocks: Map<number, Block | null>, chunk: Chunk, single: boolean): Hit | undefined {
  const { index, id, name, argumentsDelta } = chunk
  if (index === undefined) return
  const prev = blocks.get(index)
  if (chunk.type === 'block-end') {
    blocks.delete(index)
    return
  }
  if (chunk.type !== 'tool-call-delta' || prev === null) return
  if (name && name !== 'run_code') {
    blocks.set(index, null)
    return
  }
  if ((!single && !id) || (prev?.id && id && prev.id !== id) || typeof argumentsDelta !== 'string') {
    blocks.set(index, null)
    return
  }
  const block = prev ?? { parser: new ArgumentGuard(), pending: '', named: single, id }
  blocks.set(index, block)
  if (id) block.id = id
  if (name) block.named = true
  if (!block.named) {
    if (block.pending.length + argumentsDelta.length > 4096) {
      blocks.set(index, null)
    } else block.pending += argumentsDelta
    return
  }
  const hit = block.parser.push(block.pending + argumentsDelta)
  block.pending = ''
  if (hit) blocks.set(index, null)
  return hit
}

export function installPtc(
  ctx: Context, mode: () => GuardMode, prompt: () => boolean,
  isMain: ((request: Request) => boolean) | undefined,
) {
  const hooks = ctx as unknown as Hooks
  ctx.inject(['systemPrompt', 'tools'], child => {
    const host = child as unknown as PromptHost
    host.systemPrompt.section({
      name: 'toolbox:ptc-description', order: 801,
      text({ scope }) {
        if (!prompt()) return ''
        try { return host.tools.get('run_code', scope) ? guidance : '' } catch { return '' }
      },
    })
  })

  // The loop reuses its abort signal across attempts and steps, not across turns.
  const positions = new WeakMap<AbortSignal, Owner>()
  const spent = new WeakSet<AbortSignal>()
  let active = true
  ctx.effect(() => () => { active = false }, 'toolbox: PTC lifetime')
  hooks.on('agent/request', ({ agent, signal, turn, step }, next) => {
    const sessionId = agent?.session?.id
    if (signal && sessionId && Number.isSafeInteger(turn) && Number.isSafeInteger(step)) {
      positions.set(signal, { sessionId, turn, step, pending: false })
    } else if (signal) positions.delete(signal)
    return next()
  })
  hooks.on('agent/request-error', ({ agent, signal, turn, step, failure }, next) => {
    const position = positions.get(signal)
    if (failure?.code !== failureCode || !position?.pending
      || position.sessionId !== agent?.session?.id || turn !== position.turn || step !== position.step) return next()
    position.pending = false
    signal.throwIfAborted()
    return Promise.resolve({ kind: 'retry' })
  })
  hooks.on('llm/stream', (request, next) => {
    const source = next()
    const { signal } = request
    const policy = mode()
    if (!signal || !request.sessionId || !request.tools?.some(t => t.name === 'run_code')
      || (policy !== 'stop' && policy !== 'retry')) return source
    const position = positions.get(signal)
    if (!position || position.sessionId !== request.sessionId || !isMain?.(request)) return source
    const single = request.tools.length === 1
    return watch(signal, position)

    async function* watch(signal: AbortSignal, owner: Owner): AsyncGenerator<Chunk> {
      const blocks = new Map<number, Block | null>()
      let violation: Hit | undefined
      for await (const chunk of source) {
        if (active && positions.get(signal) === owner) {
          signal.throwIfAborted()
          const hit = inspectDelta(blocks, chunk, single)
          if (hit) { violation = hit; break }
        }
        yield chunk
      }
      // Leaving for-await closes the original iterator before recovery is offered.
      if (!violation) return
      signal.throwIfAborted()
      const retry = active && policy === 'retry' && !spent.has(signal) && positions.get(signal) === owner
      const cause = violation.reason === 'length' ? '长度超限' : '重复输出'
      const message = `PTC 防护：run_code.${violation.field} ${cause}，本次生成已停止。`
      // Throw on terminal failure: a finish.error would re-enter the host’s always-retry policy.
      if (!retry) throw new Error(`${message}可发送“继续”重试。`)
      spent.add(signal)
      owner.pending = true
      yield { type: 'finish', reason: { kind: 'error', failure: { code: failureCode, message } } }
    }
  })
}
