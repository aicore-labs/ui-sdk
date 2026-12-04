import { asRecord } from './json.js'

export type ThemeHandler = (theme: string) => void
export type ThemeTokens = Readonly<Record<string, string>>

const TOKEN_PREFIX = '--'
const MAX_TOKENS = 64
const MAX_TOKEN_LENGTH = 512

/** Keeps only valid CSS custom properties; malformed entries are dropped instead of thrown. */
function sanitizeTokens(value: unknown): ThemeTokens {
  const record = asRecord(value)
  if (!record) return {}
  const tokens: Record<string, string> = {}
  let count = 0
  for (const [name, raw] of Object.entries(record)) {
    if (count >= MAX_TOKENS) break
    if (!name.startsWith(TOKEN_PREFIX) || name.length < 3) continue
    if (typeof raw !== 'string') continue
    const token = raw.trim()
    if (!token || token.length > MAX_TOKEN_LENGTH) continue
    tokens[name] = token
    count += 1
  }
  return tokens
}

/** Holds the host theme and fans `host/theme` notifications out to UI code. */
export class ThemeStore {
  #theme: string
  #locale: string | undefined
  #tokens: ThemeTokens = {}
  readonly #handlers = new Set<ThemeHandler>()

  constructor(initialTheme?: string) {
    this.#theme = typeof initialTheme === 'string' && initialTheme.length > 0 ? initialTheme : 'dark'
  }

  get theme(): string {
    return this.#theme
  }

  get locale(): string | undefined {
    return this.#locale
  }

  /** Host theme tokens (CSS custom properties) from the latest payload. */
  get tokens(): ThemeTokens {
    return this.#tokens
  }

  on(handler: ThemeHandler): () => void {
    if (typeof handler !== 'function') throw new TypeError('theme handler must be a function')
    this.#handlers.add(handler)
    return () => {
      this.#handlers.delete(handler)
    }
  }

  /** Applies a `host/theme` payload; returns false for payloads without a usable theme. */
  apply(params: unknown): boolean {
    const record = asRecord(params)
    const theme = record?.theme
    if (typeof theme !== 'string' || theme.length === 0) return false
    const locale = record?.locale
    this.#theme = theme
    if (typeof locale === 'string') this.#locale = locale
    if (record?.tokens !== undefined) this.#tokens = sanitizeTokens(record.tokens)
    for (const handler of [...this.#handlers]) {
      try {
        handler(theme)
      } catch {
        // A broken listener must not break the link.
      }
    }
    return true
  }

  dispose(): void {
    this.#handlers.clear()
  }
}
