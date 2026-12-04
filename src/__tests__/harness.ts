import { connect } from '../client.js'
import type { ConnectOptions, ExtensionClient } from '../client.js'
import { RPC_ERROR } from '../errors.js'
import type { MessageListener, MessagePortLike, ParentWindowLike, WindowLike } from '../transport.js'
import type { ExtensionContext } from '../types.js'

export type JsonFrame = Record<string, unknown>

export const DEFAULT_CONTEXT: ExtensionContext = {
  extension: { id: 'com.example.test', version: '1.0.0' },
  host: { version: '0.6.0', locale: 'zh-CN', theme: 'dark' },
  window: { mode: 'embedded', instanceId: 'main:view-1' },
  settings: { REFRESH_MS: 500 },
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** In-memory `MessagePort`: synchronous delivery keeps the assertions deterministic. */
export class FakePort implements MessagePortLike {
  readonly sent: JsonFrame[] = []
  readonly received: JsonFrame[] = []
  started = false
  closed = false
  readonly #listeners = new Set<MessageListener>()
  #peer: FakePort | undefined

  static pair(): [FakePort, FakePort] {
    const first = new FakePort()
    const second = new FakePort()
    first.#peer = second
    second.#peer = first
    return [first, second]
  }

  postMessage(message: unknown): void {
    const frame = message as JsonFrame
    this.sent.push(frame)
    this.#peer?.deliver(frame)
  }

  addEventListener(_type: 'message', listener: MessageListener): void {
    this.#listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: MessageListener): void {
    this.#listeners.delete(listener)
  }

  start(): void {
    this.started = true
  }

  close(): void {
    this.closed = true
  }

  get listenerCount(): number {
    return this.#listeners.size
  }

  deliver(frame: unknown): void {
    this.received.push(frame as JsonFrame)
    for (const listener of [...this.#listeners]) listener({ data: frame })
  }
}

export class FakeWindow implements WindowLike {
  readonly posted: { message: JsonFrame; targetOrigin: string }[] = []
  parent: ParentWindowLike | null = null
  readonly #listeners = new Set<MessageListener>()

  postMessage(message: unknown, targetOrigin: string): void {
    this.posted.push({ message: message as JsonFrame, targetOrigin })
  }

  addEventListener(_type: 'message', listener: MessageListener): void {
    this.#listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: MessageListener): void {
    this.#listeners.delete(listener)
  }

  get listenerCount(): number {
    return this.#listeners.size
  }

  dispatch(event: { data: unknown; source?: unknown; ports?: unknown[] }): void {
    for (const listener of [...this.#listeners]) listener(event)
  }
}

export type HostAnswer = (method: string, params: unknown) => unknown

/** Mirrors the authorization table of contract §4: unknown methods are `-32601`. */
export function defaultHostAnswer(method: string, params: unknown): unknown {
  switch (method) {
    case 'host/storage.get':
      return { value: 'watchlist' }
    case 'host/storage.set':
    case 'host/storage.delete':
    case 'host/openExternal':
    case 'host/notifications.show':
    case 'host/window.state.set':
      return { ok: true }
    case 'host/window.popout':
      return { mode: 'window' }
    case 'host/window.dock':
      return { mode: 'embedded' }
    case 'host/settings.get':
      return { values: { REFRESH_MS: 500 } }
    case 'host/window.state.get':
      return { state: { scroll: 0 } }
    case 'host/llm.models':
      return {
        granted: true,
        default: 'mdl-a',
        models: [
          {
            id: 'mdl-a',
            name: 'DeepSeek Chat',
            provider: 'deepseek',
            model: 'deepseek-chat',
            tags: ['chat'],
            health: 'ready',
          },
        ],
        limits: { maxMessages: 64, maxInputBytes: 262144, maxOutputTokens: 4096, timeoutMs: 120000 },
      }
    case 'host/llm.chat':
      return {
        model: 'mdl-a',
        message: { role: 'assistant', content: 'ok' },
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      }
    case 'echo':
      return params
    default:
      throw Object.assign(new Error('method not found or unauthorized'), { code: RPC_ERROR.methodNotFound })
  }
}

export class FakeParent implements ParentWindowLike {
  readonly posted: { message: JsonFrame; targetOrigin: string }[] = []
  readonly #host: FakeHost

  constructor(host: FakeHost) {
    this.#host = host
  }

  postMessage(message: unknown, targetOrigin: string): void {
    const frame = message as JsonFrame
    this.posted.push({ message: frame, targetOrigin })
    if (frame.method === 'ext/hello') {
      this.#host.answerHello(frame, this)
      return
    }
    this.#host.handleFrame(frame, (response) => this.#host.window.dispatch({ data: response, source: this }))
  }
}

export interface FakeHostOptions {
  answer?: HostAnswer
  protocol?: number
  context?: ExtensionContext
  /** `false` models a `host/init` without a transferred `MessagePort`. */
  transferPort?: boolean
  /** `wrong` answers with a nonce the UI never generated. */
  nonceEcho?: 'echo' | 'wrong'
  /** Queue host answers until `flushAnswers()` is called. */
  deferAnswers?: boolean
}

/** Minimal counterpart of the Agent Studio host for the UI link. */
export class FakeHost {
  readonly window: FakeWindow
  readonly parent: FakeParent
  readonly ui: FakePort
  readonly host: FakePort
  readonly frames: JsonFrame[] = []
  readonly hellos: JsonFrame[] = []
  readonly #answer: HostAnswer
  readonly #protocol: number
  readonly #context: ExtensionContext
  readonly #transferPort: boolean
  readonly #nonceEcho: 'echo' | 'wrong'
  readonly #deferAnswers: boolean
  readonly #queued: { frame: JsonFrame; reply: (response: JsonFrame) => void }[] = []

  constructor(options: FakeHostOptions = {}) {
    const [ui, host] = FakePort.pair()
    this.ui = ui
    this.host = host
    this.#answer = options.answer ?? defaultHostAnswer
    this.#protocol = options.protocol ?? 1
    this.#context = options.context ?? DEFAULT_CONTEXT
    this.#transferPort = options.transferPort ?? true
    this.#nonceEcho = options.nonceEcho ?? 'echo'
    this.#deferAnswers = options.deferAnswers ?? false
    this.window = new FakeWindow()
    this.parent = new FakeParent(this)
    this.window.parent = this.parent
    this.host.addEventListener('message', (event) => {
      this.handleFrame(event.data as JsonFrame, (response) => this.host.postMessage(response))
    })
  }

  answerHello(hello: JsonFrame, source: ParentWindowLike): void {
    this.hellos.push(hello)
    const echoed = (hello.params as { nonce?: string } | undefined)?.nonce
    this.window.dispatch({
      data: {
        jsonrpc: '2.0',
        method: 'host/init',
        params: {
          protocol: this.#protocol,
          nonce: this.#nonceEcho === 'wrong' ? 'deadbeef' : echoed,
          context: this.#context,
        },
      },
      source,
      ports: this.#transferPort ? [this.ui] : [],
    })
  }

  handleFrame(frame: JsonFrame, reply: (response: JsonFrame) => void): void {
    this.frames.push(frame)
    if (typeof frame.method !== 'string' || frame.id === undefined || frame.id === null) return
    if (this.#deferAnswers) {
      this.#queued.push({ frame, reply })
      return
    }
    this.#respond(frame, reply)
  }

  /** Pushes a host→UI frame (notification or `ui/tool.call` request). */
  push(frame: JsonFrame): void {
    if (this.#transferPort) this.host.postMessage(frame)
    else this.window.dispatch({ data: frame, source: this.parent })
  }

  flushAnswers(): void {
    for (const item of this.#queued.splice(0)) this.#respond(item.frame, item.reply)
  }

  sent(method: string): JsonFrame[] {
    return this.frames.filter((frame) => frame.method === method)
  }

  replyTo(id: unknown): JsonFrame | undefined {
    return this.frames.find((frame) => frame.id === id && frame.method === undefined)
  }

  #respond(frame: JsonFrame, reply: (response: JsonFrame) => void): void {
    const method = typeof frame.method === 'string' ? frame.method : ''
    try {
      reply({ jsonrpc: '2.0', id: frame.id, result: this.#answer(method, frame.params) })
    } catch (error) {
      const failure = error as { code?: unknown; message?: unknown }
      const code = typeof failure.code === 'number' ? failure.code : RPC_ERROR.internal
      const message = typeof failure.message === 'string' ? failure.message : 'error'
      reply({ jsonrpc: '2.0', id: frame.id, error: { code, message } })
    }
  }
}

export interface HarnessOptions extends FakeHostOptions {
  connectOptions?: Omit<ConnectOptions, 'self' | 'parent'>
}

export interface Harness {
  host: FakeHost
  client: ExtensionClient
}

export async function connectHarness(options: HarnessOptions = {}): Promise<Harness> {
  const host = new FakeHost(options)
  const client = await connect({ self: host.window, parent: host.parent, ...options.connectOptions })
  return { host, client }
}
