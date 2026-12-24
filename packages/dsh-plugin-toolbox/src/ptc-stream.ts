import { randomUUID } from 'node:crypto'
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
interface Session { id: string; append(type: 'llm/retry' | 'llm/retry-started', data: object): void }
interface Position { signal: AbortSignal; turn: number; step: number; agent: { session: Session } }
interface Failure { code: string; message: string }
interface LoopApi { isAgentLoopRequest(request: Request): boolean; LlmError: { fromFailure(failure: Failure): Error } }
interface Owner {
  sessionId: string
  turn: number
  step: number
  limit: number
  used: number
  chain?: { id: string; provider: string; base: number }
  pending?: Hit
  correction?: string
}
interface Request { signal?: AbortSignal; sessionId?: string; tools?: { name: string }[] }
interface Chunk { type: string; index?: number; id?: string; name?: string; argumentsDelta?: string; reason?: unknown }
type Stream = AsyncIterable<Chunk>
interface Hooks {
  on(name: 'agent/request', fn: (position: Position, next: () => unknown) => unknown): void
  on(name: 'agent/request-error', fn: (event: Position & { failure: Failure; provider: string }, next: () => unknown) => unknown): void
  on(name: 'llm/stream', fn: (request: Request, next: () => Stream) => Stream): void
}
interface PromptHost {
  tools: { get(name: string, scope?: unknown): unknown }
  systemPrompt: {
    section(section: { name: string; order: number; text(context: { scope?: unknown }): string }): unknown
    context(entry: { name: string; order: number; required: boolean; text(context: { signal?: AbortSignal; session?: Session }): string }): unknown
  }
}

// Resolve from the loop, not a plugin dependency: the marker lives in a module-local WeakSet.
export function loopApi(installAnchor?: string): LoopApi | undefined {
  if (!installAnchor) return
  try {
    const loop = createRequire(installAnchor).resolve('@deepseek-ai/dsh-agent-loop')
    const { isAgentLoopRequest, LlmError } = createRequire(loop)('@deepseek-ai/dsh-llm')
    if (typeof isAgentLoopRequest === 'function' && typeof LlmError?.fromFailure === 'function') {
      return { isAgentLoopRequest, LlmError }
    }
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

function correction(hit: Hit, retry: number): string {
  const problem = hit.reason === 'repeat' ? 'repeated a phrase' : 'exceeded the length limit'
  const target = hit.field === 'description'
    ? 'Use a new, short action phrase for description.'
    : 'Give only the necessary authorization reason in the user’s language for justification.'
  return [
    `For this retry only (attempt ${retry}): the previous run_code.${hit.field} ${problem}. The incomplete call was not executed.`,
    target,
    retry === 1 ? 'Write it once, then close the string.' : 'Use fewer words than before. Do not repeat or translate the phrase. Close the string immediately.',
    'Keep program text in code. Preserve all required arguments and permission checks.',
  ].join(' ')
}

// The host renders a retry chain per step and provider. Its counter starts at one;
// later steps can only spend what remains of the same turn's toolbox budget.
function reportRetry(session: Session, owner: Owner, provider: string, failure: Failure, signal: AbortSignal) {
  const { turn, step, used, limit } = owner
  if (owner.chain?.provider !== provider) owner.chain = { id: randomUUID(), provider, base: used - 1 }
  const { id: retryId, base } = owner.chain
  const progress = { retryId, turn, step, retry: used - base }
  session.append('llm/retry', {
    ...progress, provider, mode: 'normal', policyKey: `toolbox:ptc:${retryId}`,
    maxRetries: limit - base, delayMs: 0, failure,
  })
  signal.throwIfAborted()
  session.append('llm/retry-started', progress)
}

export function installPtc(
  ctx: Context, mode: () => GuardMode, prompt: () => boolean,
  api: LoopApi | undefined, maxRetries: () => number,
) {
  const hooks = ctx as unknown as Hooks
  const positions = new WeakMap<AbortSignal, Owner>()
  let active = true
  ctx.inject(['systemPrompt', 'tools'], child => {
    const host = child as unknown as PromptHost
    host.systemPrompt.section({
      name: 'toolbox:ptc-description', order: 801,
      text({ scope }) {
        if (!prompt()) return ''
        try { return host.tools.get('run_code', scope) ? guidance : '' } catch { return '' }
      },
    })
    // A retry reuses the step's prompt sections but refreshes runtime context before admission.
    host.systemPrompt.context({
      name: 'toolbox:ptc-recovery', order: 802, required: true,
      text({ signal, session }) {
        if (!signal || signal.aborted || !active || mode() !== 'retry') return ''
        const owner = positions.get(signal)
        return owner && owner.sessionId === session?.id ? owner.correction ?? '' : ''
      },
    })
  })

  // The loop reuses its abort signal across attempts and steps, not across turns.
  ctx.effect(() => () => { active = false }, 'toolbox: PTC lifetime')
  hooks.on('agent/request', ({ agent, signal, turn, step }, next) => {
    const sessionId = agent?.session?.id
    if (signal && sessionId && Number.isSafeInteger(turn) && Number.isSafeInteger(step)) {
      const previous = positions.get(signal)
      const sameTurn = previous?.sessionId === sessionId && previous.turn === turn
      const sameStep = sameTurn && previous.step === step
      positions.set(signal, {
        sessionId, turn, step,
        limit: sameTurn ? previous.limit : maxRetries(),
        used: sameTurn ? previous.used : 0,
        ...(sameStep && previous.chain ? { chain: previous.chain } : {}),
        ...(sameStep && previous.correction ? { correction: previous.correction } : {}),
      })
    } else if (signal) positions.delete(signal)
    return next()
  })
  hooks.on('agent/request-error', ({ agent, signal, turn, step, failure, provider }, next) => {
    const position = positions.get(signal)
    if (failure?.code !== failureCode || !position?.pending
      || position.sessionId !== agent?.session?.id || turn !== position.turn || step !== position.step) return next()
    const hit = position.pending
    delete position.pending
    signal.throwIfAborted()
    position.used++
    position.correction = correction(hit, position.used)
    reportRetry(agent.session, position, provider, failure, signal)
    return Promise.resolve({ kind: 'retry' })
  })
  hooks.on('llm/stream', (request, next) => {
    const source = next()
    const { signal } = request
    const policy = mode()
    if (!signal || !request.sessionId || !request.tools?.some(t => t.name === 'run_code')
      || (policy !== 'stop' && policy !== 'retry')) return source
    const position = positions.get(signal)
    if (!position || position.sessionId !== request.sessionId || !api?.isAgentLoopRequest(request)) return source
    delete position.correction
    const errors = api.LlmError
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
      const cause = violation.reason === 'length' ? '长度超限' : '重复输出'
      const field = `run_code.${violation.field}`
      // Throw a host LlmError: a finish.error would re-enter the provider’s always-retry policy.
      if (!active || policy !== 'retry' || mode() !== 'retry' || owner.used >= owner.limit || positions.get(signal) !== owner) {
        const count = owner.used ? `本轮已自动重试 ${owner.used} 次，` : ''
        const message = `PTC 防护：${count}${field} ${cause}，已停止生成。可发送“继续”重试。`
        throw errors.fromFailure({ code: failureCode, message })
      }
      owner.pending = violation
      const message = `PTC 防护：${field} ${cause}，本轮自动重试（${owner.used + 1}/${owner.limit}）。`
      yield { type: 'finish', reason: { kind: 'error', failure: { code: failureCode, message } } }
    }
  })
}
