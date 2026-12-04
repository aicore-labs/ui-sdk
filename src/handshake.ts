import { ExtensionError, asExtensionError } from './errors.js'
import { asRecord } from './json.js'
import type { MessageEventLike, MessagePortLike, ParentWindowLike, WindowLike } from './transport.js'
import type { ExtensionContext } from './types.js'

export const PROTOCOL_VERSION = 1
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000
export const DEFAULT_RETRY_INTERVAL_MS = 250
export const HELLO_METHOD = 'ext/hello'
export const INIT_METHOD = 'host/init'

const NONCE_BYTES = 16

interface CryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T
}

export interface HandshakeOptions {
  /** The UI window; hosts the `message` listener for `host/init`. */
  self: WindowLike
  /** The embedding window; `event.source` must be exactly this object. */
  parent: ParentWindowLike
  /** Protocol the UI speaks; contract §2 fixes it at 1. */
  protocol?: number
  timeoutMs?: number
  /** Re-send `ext/hello` at this interval until the host answers. */
  retryIntervalMs?: number
  /** Test seam; defaults to 16 CSPRNG bytes rendered as hex. */
  nonceFactory?: () => string
  /** `'*'` is acceptable: the host validates source/origin on its side. */
  targetOrigin?: string
}

export interface HandshakeResult {
  nonce: string
  context: ExtensionContext
  /** Absent when the host answered without transferring a port (contract §2 fallback). */
  port: MessagePortLike | undefined
}

/** 16 random bytes from `crypto.getRandomValues`, hex encoded (contract §2 step 1). */
export function randomNonce(byteLength: number = NONCE_BYTES): string {
  const candidate = (globalThis as { crypto?: CryptoLike }).crypto
  if (!candidate || typeof candidate.getRandomValues !== 'function') {
    throw new ExtensionError('NONCE_UNAVAILABLE', 'crypto.getRandomValues is required to generate the handshake nonce')
  }
  const bytes = new Uint8Array(byteLength)
  candidate.getRandomValues(bytes)
  let nonce = ''
  for (const byte of bytes) nonce += byte.toString(16).padStart(2, '0')
  return nonce
}

/**
 * Contract §2 handshake: listen first, send `ext/hello`, accept exactly one
 * `host/init` whose nonce and protocol match.
 */
export function performHandshake(options: HandshakeOptions): Promise<HandshakeResult> {
  const protocol = options.protocol ?? PROTOCOL_VERSION
  const timeoutMs = options.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
  const expectedParent = options.parent
  const targetOrigin = options.targetOrigin ?? '*'

  let nonce: string
  try {
    nonce = (options.nonceFactory ?? (() => randomNonce()))()
  } catch (error) {
    return Promise.reject(asExtensionError(error, 'NONCE_UNAVAILABLE'))
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    return Promise.reject(new ExtensionError('INVALID_NONCE', 'handshake nonce must be a non-empty string'))
  }

  return new Promise<HandshakeResult>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let retry: ReturnType<typeof setInterval> | undefined

    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (retry !== undefined) clearInterval(retry)
      options.self.removeEventListener('message', onMessage)
      settle()
    }

    function onMessage(event: MessageEventLike): void {
      if (settled) return
      if (event.source !== expectedParent) return
      const data = asRecord(event.data)
      if (!data || data.jsonrpc !== '2.0' || data.method !== INIT_METHOD) return
      const params = asRecord(data.params)
      if (!params || params.nonce !== nonce) return
      if (params.protocol !== protocol) {
        finish(() =>
          reject(
            new ExtensionError(
              'PROTOCOL_MISMATCH',
              `host answered protocol ${String(params.protocol)} but ${protocol} was requested`,
            ),
          ),
        )
        return
      }
      const context = asRecord(params.context)
      if (!context) return
      const ports = Array.isArray(event.ports) ? event.ports : []
      const port = ports[0] as MessagePortLike | undefined
      finish(() => resolve({ nonce, context: context as unknown as ExtensionContext, port }))
    }

    timer = setTimeout(() => {
      finish(() =>
        reject(new ExtensionError('HANDSHAKE_TIMEOUT', `handshake timed out after ${timeoutMs}ms`, { timeoutMs })),
      )
    }, timeoutMs)

    options.self.addEventListener('message', onMessage)

    // 宿主可能在 iframe 开始加载后才挂上 message 监听；重发 hello 直到
    // host/init 到达或超时，避免一次性消息丢掉导致必然超时。
    const hello = { jsonrpc: '2.0', method: HELLO_METHOD, params: { protocol, nonce } }
    const sendHello = (): void => {
      if (settled) return
      try {
        expectedParent.postMessage(hello, targetOrigin)
      } catch (error) {
        finish(() => reject(asExtensionError(error, 'HANDSHAKE_FAILED')))
      }
    }
    sendHello()
    retry = setInterval(sendHello, retryIntervalMs)
  })
}
