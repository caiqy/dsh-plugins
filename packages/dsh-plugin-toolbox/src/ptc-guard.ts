export const retryChoices = [1, 2, 3, 4, 5] as const
export const defaultRetries = 3

type Field = 'description' | 'justification'
export interface Hit {
  field: Field
  reason: 'length' | 'repeat'
  length: number
}

function repeats(chars: string[]) {
  const n = chars.length
  for (let size = 8; size <= 40 && size * 6 <= n; size++) {
    let i = n - 1
    while (i >= n - 5 * size && chars[i] === chars[i - size]) i--
    if (i < n - 5 * size && /[\p{L}\p{N}]/u.test(chars.slice(-size).join(''))) return true
  }
  return false
}

/** Streaming JSON lexer. Never buffer code, nested values or the whole argument string. */
export class ArgumentGuard {
  private phase: 'start' | 'key' | 'colon' | 'value' | 'after' | 'done' = 'start'
  private nested: string[] = []
  private quoted = false
  private escape = ''
  private key = ''
  private field?: Field
  private chars: string[] = []
  private high = ''
  private primitive = ''

  private accept(c: string): Hit | false | undefined {
    if (this.phase === 'key') {
      if (this.key.length < 14) this.key += c
      return
    }
    if (!this.field) return
    if (this.high) {
      if (!/[\uDC00-\uDFFF]/.test(c)) return false
      c = this.high + c
      this.high = ''
    } else if (/[\uD800-\uDBFF]/.test(c)) {
      this.high = c
      return
    }
    this.chars.push(c)
    const length = this.chars.length
    if (length > (this.field === 'description' ? 256 : 512)) return { field: this.field, length, reason: 'length' }
    if (repeats(this.chars)) return { field: this.field, length, reason: 'repeat' }
  }

  private stop(): undefined {
    this.phase = 'done'
    return undefined
  }

  push(delta: string): Hit | undefined {
    if (this.phase === 'done') return
    for (let i = 0; i < delta.length; i++) {
      let c = delta[i]
      if (this.quoted) {
        if (this.escape) {
          this.escape += c
          if (this.escape[1] === 'u' && this.escape.length < 6) continue
          try { c = JSON.parse(`"${this.escape}"`) } catch { return this.stop() }
          this.escape = ''
        } else if (c === '\\') {
          this.escape = c
          continue
        } else if (c === '"') {
          this.quoted = false
          if (!this.nested.length) this.phase = this.phase === 'key' ? 'colon' : 'after'
          continue
        } else if (c.charCodeAt(0) < 32) return this.stop()
        if (!this.nested.length) {
          const hit = this.accept(c)
          if (hit === false) return this.stop()
          if (hit) { this.stop(); return hit }
        }
        continue
      }
      if (/\s/.test(c)) continue
      if (this.nested.length) {
        if (c === '"') this.quoted = true
        else if (c === '{' || c === '[') this.nested.push(c === '{' ? '}' : ']')
        else if (c === '}' || c === ']') {
          if (this.nested.pop() !== c) return this.stop()
          if (!this.nested.length) this.phase = 'after'
        }
        if (this.nested.length > 128) return this.stop()
        continue
      }
      if (this.phase === 'start') {
        if (c !== '{') return this.stop()
        this.phase = 'key'
      } else if (this.phase === 'key') {
        if (c !== '"') return this.stop()
        this.key = ''
        this.quoted = true
      } else if (this.phase === 'colon') {
        if (c !== ':') return this.stop()
        this.phase = 'value'
      } else if (this.phase === 'value') {
        if (c === '"') {
          this.field = this.key === 'description' || this.key === 'justification' ? this.key : undefined
          this.chars = []
          this.high = ''
          this.quoted = true
        } else if (c === '{' || c === '[') this.nested.push(c === '{' ? '}' : ']')
        else {
          this.phase = 'after'
          this.primitive = c
        }
      } else if (c === ',') {
        if (this.primitive) {
          try { JSON.parse(this.primitive) } catch { return this.stop() }
          this.primitive = ''
        }
        this.phase = 'key'
      } else if (this.primitive && this.primitive.length < 64 && /[a-z0-9.+-]/i.test(c)) {
        this.primitive += c
      } else return this.stop()
    }
  }
}
