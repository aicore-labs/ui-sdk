import { ExtensionError, RPC_ERROR, RPC_ERROR_MESSAGE, asExtensionError } from './errors.js'
import { asRecord } from './json.js'
import type { MessageEventLike, MessagePortLike } from './transport.js'

export type JsonRpcId = string | number

export interface RpcErrorObject {
  code: number
  message: string
  data?: unknown
}

/** What an inbound request handler must answer with. */
export type RpcResponse = { result: unknown } | { error: RpcErrorObject }

export interface RpcCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export type RpcRequestHandler = (method: string, params: unknown) => RpcResponse | Promise<RpcResponse>

export interface RpcClientOptions {
  port: MessagePortLike
  /** Per-call timeout, contract default 30 s. */
  defaultTimeoutMs?: number
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const CANCEL_METHOD = '$/cancel'

interface PendingCall {
  method: string
  resolve(value: unknown): void
  reject(reason: unknown): void
  timer: ReturnType<typeof setTimeout>
  detach?: () => void
}

/** JSON-RPC 2.0 client for one UI link; one object per posted frame, no batching. */
export class RpcClient {
  readonly #port: MessagePortLike
  readonly #defaultTimeoutMs: number
  readonly #pending = new Map<JsonRpcId, PendingCall>()
  readonly #listeners = new Map<string, Set<(params: unknown) => void>>()
  #requestHandler: RpcRequestHandler | undefined
  #nextId = 1
  #started = false
  #disposed = false
  #disposedError: ExtensionError | undefined

  constructor(options: RpcClientOptions) {
    this.#port = options.port
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  /** Attaches the port listener; safe to call once, repeated calls are ignored. */
  start(): void {
    if (this.#started || this.#disposed) return
    this.#started = true
    this.#port.addEventListener('message', this.#onMessage)
    this.#port.start?.()
  }

  /** Handles inbound host→UI requests such as `ui/tool.call`. */
  onRequest(handler: RpcRequestHandler): void {
    if (typeof handler !== 'function') throw new TypeError('request handler must be a function')
    this.#requestHandler = handler
  }

  on(method: string, handler: (params: unknown) => void): () => void {
    if (typeof handler !== 'function') throw new TypeError('notification handler must be a function')
    let handlers = this.#listeners.get(method)
    if (!handlers) {
      handlers = new Set()
      this.#listeners.set(method, handlers)
    }
    handlers.add(handler)
    return () => {
      handlers.delete(handler)
    }
  }

  call(method: string, params?: unknown, options: RpcCallOptions = {}): Promise<unknown> {
    if (this.#disposed) return Promise.reject(this.#rejection())
    if (typeof method !== 'string' || method.length === 0) {
      return Promise.reject(new ExtensionError(RPC_ERROR.invalidRequest, 'method must be a non-empty string'))
    }
    const signal = options.signal
    if (signal?.aborted === true) {
      return Promise.reject(
        new ExtensionError(RPC_ERROR.cancelled, RPC_ERROR_MESSAGE[RPC_ERROR.cancelled] ?? 'cancelled', { method }),
      )
    }

    const id = this.#nextId++
    const timeoutMs = options.timeoutMs ?? this.#defaultTimeoutMs

    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingCall = {
        method,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#settle(id)
          reject(
            new ExtensionError(RPC_ERROR.timeout, RPC_ERROR_MESSAGE[RPC_ERROR.timeout] ?? 'timeout', {
              method,
              timeoutMs,
            }),
          )
        }, timeoutMs),
      }

      if (signal) {
        const onAbort = (): void => {
          if (!this.#pending.has(id)) return
          this.#settle(id)
          this.#notify(CANCEL_METHOD, { id })
          reject(
            new ExtensionError(RPC_ERROR.cancelled, RPC_ERROR_MESSAGE[RPC_ERROR.cancelled] ?? 'cancelled', { method }),
          )
        }
        signal.addEventListener('abort', onAbort, { once: true })
        pending.detach = () => signal.removeEventListener('abort', onAbort)
      }

      this.#pending.set(id, pending)
      try {
        this.#post(this.#frame(id, method, params))
      } catch (error) {
        this.#settle(id)
        reject(asExtensionError(error))
      }
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.#disposed) return
    try {
      this.#notify(method, params)
    } catch {
      // Notifications are fire-and-forget: a closed port must not throw at call sites.
    }
  }

  /** Rejects every pending call and detaches from the port. */
  dispose(reason?: ExtensionError | string): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#disposedError = this.#toDisposalError(reason)
    const ids = [...this.#pending.keys()]
    for (const id of ids) {
      const pending = this.#pending.get(id)
      this.#settle(id)
      pending?.reject(this.#disposedError)
    }
    this.#listeners.clear()
    if (this.#started) {
      this.#port.removeEventListener?.('message', this.#onMessage)
      this.#started = false
    }
    this.#port.close?.()
  }

  #toDisposalError(reason?: ExtensionError | string): ExtensionError {
    if (reason instanceof ExtensionError) return reason
    return new ExtensionError(RPC_ERROR.cancelled, reason ?? 'client disposed')
  }

  #rejection(): ExtensionError {
    return this.#disposedError ?? new ExtensionError(RPC_ERROR.cancelled, 'client disposed')
  }

  #frame(id: JsonRpcId, method: string, params: unknown): Record<string, unknown> {
    const frame: Record<string, unknown> = { jsonrpc: '2.0', id, method }
    if (params !== undefined) frame.params = params
    return frame
  }

  #post(frame: unknown): void {
    this.#port.postMessage(frame)
  }

  #notify(method: string, params?: unknown): void {
    const frame: Record<string, unknown> = { jsonrpc: '2.0', method }
    if (params !== undefined) frame.params = params
    this.#post(frame)
  }

  #settle(id: JsonRpcId): void {
    const pending = this.#pending.get(id)
    if (!pending) return
    this.#pending.delete(id)
    clearTimeout(pending.timer)
    pending.detach?.()
  }

  readonly #onMessage = (event: MessageEventLike): void => {
    const frame = asRecord(event.data)
    if (!frame || frame.jsonrpc !== '2.0') return
    if (typeof frame.method === 'string') {
      this.#handleInbound(frame.method, frame.params, frame.id)
      return
    }
    this.#handleResponse(frame)
  }

  #handleInbound(method: string, params: unknown, id: unknown): void {
    if (id === undefined || id === null) {
      this.#dispatchNotification(method, params)
      return
    }
    if (typeof id !== 'string' && typeof id !== 'number') return
    void this.#answerRequest(id, method, params)
  }

  async #answerRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    const handler = this.#requestHandler
    let response: RpcResponse
    if (!handler) {
      response = {
        error: { code: RPC_ERROR.methodNotFound, message: RPC_ERROR_MESSAGE[RPC_ERROR.methodNotFound] ?? 'method not found' },
      }
    } else {
      try {
        response = await handler(method, params)
      } catch (error) {
        const failure = asExtensionError(error)
        const code = typeof failure.code === 'number' ? failure.code : RPC_ERROR.internal
        response = { error: { code, message: failure.message } }
      }
    }
    if (this.#disposed) return
    try {
      if ('error' in response) this.#post({ jsonrpc: '2.0', id, error: response.error })
      else this.#post({ jsonrpc: '2.0', id, result: response.result })
    } catch {
      // The link is gone; the host will time the call out on its side.
    }
  }

  #handleResponse(frame: Record<string, unknown>): void {
    const id = frame.id
    if (typeof id !== 'string' && typeof id !== 'number') return
    const pending = this.#pending.get(id)
    if (!pending) return
    this.#settle(id)
    const error = frame.error
    if (error !== undefined) {
      const record = asRecord(error)
      if (!record || typeof record.code !== 'number') {
        pending.reject(new ExtensionError(RPC_ERROR.internal, 'malformed JSON-RPC error', error))
        return
      }
      const message = typeof record.message === 'string' ? record.message : 'error'
      pending.reject(new ExtensionError(record.code, message, record.data))
      return
    }
    pending.resolve(frame.result)
  }

  #dispatchNotification(method: string, params: unknown): void {
    if (method === CANCEL_METHOD) this.#applyRemoteCancel(params)
    const handlers = this.#listeners.get(method)
    if (!handlers) return
    for (const handler of [...handlers]) {
      try {
        handler(params)
      } catch {
        // A broken listener must not break the link.
      }
    }
  }

  #applyRemoteCancel(params: unknown): void {
    const id = asRecord(params)?.id
    if (typeof id !== 'string' && typeof id !== 'number') return
    const pending = this.#pending.get(id)
    if (!pending) return
    this.#settle(id)
    pending.reject(
      new ExtensionError(RPC_ERROR.cancelled, RPC_ERROR_MESSAGE[RPC_ERROR.cancelled] ?? 'cancelled', {
        method: pending.method,
      }),
    )
  }
}
