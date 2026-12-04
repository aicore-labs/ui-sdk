import type { ExtensionErrorShape } from './types.js'

/** JSON-RPC and as-ext v1 error codes (`protocol/methods.json`). */
export const RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  timeout: -32001,
  cancelled: -32002,
  processUnavailable: -32003,
  resourceLimit: -32004,
  uiNotOpen: -32005,
  businessFloor: -32010,
} as const

/** Canonical texts; conformance vectors compare `error.message` against these. */
export const RPC_ERROR_MESSAGE: Readonly<Record<number, string>> = {
  [RPC_ERROR.parse]: 'parse error',
  [RPC_ERROR.invalidRequest]: 'invalid request',
  [RPC_ERROR.methodNotFound]: 'method not found or unauthorized',
  [RPC_ERROR.invalidParams]: 'invalid params',
  [RPC_ERROR.internal]: 'internal error',
  [RPC_ERROR.timeout]: 'timeout',
  [RPC_ERROR.cancelled]: 'cancelled',
  [RPC_ERROR.processUnavailable]: 'process unavailable',
  [RPC_ERROR.resourceLimit]: 'resource limit',
  [RPC_ERROR.uiNotOpen]: 'ui not open',
}

/** Protocol errors the SDK raises itself (handshake failures and local misuse). */
export class ExtensionError extends Error implements ExtensionErrorShape {
  readonly code: number | string
  readonly data?: unknown

  constructor(code: number | string, message: string, data?: unknown) {
    super(message)
    this.name = 'ExtensionError'
    this.code = code
    if (data !== undefined) this.data = data
  }

  toJSON(): ExtensionErrorShape {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data }
  }
}

export function isExtensionError(value: unknown): value is ExtensionError {
  return value instanceof ExtensionError
}

/** Normalises anything thrown into an {@link ExtensionError}. */
export function asExtensionError(value: unknown, fallbackCode: number | string = RPC_ERROR.internal): ExtensionError {
  if (isExtensionError(value)) return value
  if (value instanceof Error) return new ExtensionError(fallbackCode, value.message)
  return new ExtensionError(fallbackCode, String(value))
}

/** `-32001 … -32005` are reserved by the protocol and must not carry business meaning. */
export function isReservedErrorCode(code: number | string): boolean {
  return typeof code === 'number' && code >= -32005 && code <= -32001
}
