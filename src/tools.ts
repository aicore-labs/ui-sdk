import { ExtensionError, RPC_ERROR, RPC_ERROR_MESSAGE, isExtensionError, isReservedErrorCode } from './errors.js'
import { asNonEmptyString, asRecord } from './json.js'

export interface ToolCallContext {
  callId: string
  signal: AbortSignal
}

export type ToolHandler = (args: unknown, ctx: ToolCallContext) => unknown | Promise<unknown>

export interface ToolCallError {
  /** Business code; reserved protocol codes (`-32001…-32005`) collapse to `TOOL_ERROR`. */
  code: number | string
  message: string
  data?: unknown
}

/** Contract §5 result envelope: success is `{result}`, business failure is `{ok:false,error}`. */
export type ToolResultEnvelope = { result: unknown } | { ok: false; error: ToolCallError }

/** What the JSON-RPC layer has to answer for an inbound `ui/tool.call`. */
export type ToolDispatch = { kind: 'result'; result: unknown } | { kind: 'error'; code: number; message: string }

const TOOL_ERROR = 'TOOL_ERROR'
const CANCELLED_ENVELOPE: ToolResultEnvelope = { ok: false, error: { code: 'CANCELLED', message: 'tool call cancelled' } }

function businessFailure(error: unknown): ToolResultEnvelope {
  const message = error instanceof Error ? error.message : String(error)
  if (!isExtensionError(error)) return { ok: false, error: { code: TOOL_ERROR, message } }
  const code = isReservedErrorCode(error.code) ? TOOL_ERROR : error.code
  return error.data === undefined
    ? { ok: false, error: { code, message } }
    : { ok: false, error: { code, message, data: error.data } }
}

async function runHandler(
  handler: ToolHandler,
  args: unknown,
  callId: string,
  signal: AbortSignal,
): Promise<ToolResultEnvelope> {
  try {
    return { result: await handler(args, { callId, signal }) }
  } catch (error) {
    return businessFailure(error)
  }
}

function raceWithAbort(work: Promise<ToolResultEnvelope>, signal: AbortSignal): Promise<ToolResultEnvelope> {
  if (signal.aborted) return Promise.resolve(CANCELLED_ENVELOPE)
  return new Promise<ToolResultEnvelope>((resolve) => {
    const onAbort = (): void => resolve(CANCELLED_ENVELOPE)
    signal.addEventListener('abort', onAbort, { once: true })
    void work.then((envelope) => {
      signal.removeEventListener('abort', onAbort)
      resolve(envelope)
    })
  })
}

/** Registry for the handlers a UI exposes to `ui/tool.call` (contract §5). */
export class ToolRegistry {
  readonly #handlers = new Map<string, ToolHandler>()
  readonly #inflight = new Map<string, AbortController>()

  define(name: string, handler: ToolHandler): void {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ExtensionError('INVALID_TOOL', 'tool name must be a non-empty string')
    }
    if (typeof handler !== 'function') {
      throw new ExtensionError('INVALID_TOOL', `handler for tool "${name}" must be a function`)
    }
    this.#handlers.set(name, handler)
  }

  has(name: string): boolean {
    return this.#handlers.has(name)
  }

  names(): string[] {
    return [...this.#handlers.keys()]
  }

  /** Aborts one inflight call; unknown ids are a no-op (contract §5 cancellation). */
  cancel(callId: string): boolean {
    const controller = this.#inflight.get(callId)
    if (!controller) return false
    controller.abort()
    return true
  }

  cancelAll(reason = 'registry disposed'): void {
    for (const controller of this.#inflight.values()) controller.abort(reason)
    this.#inflight.clear()
    this.#handlers.clear()
  }

  async dispatch(params: unknown): Promise<ToolDispatch> {
    const record = asRecord(params)
    const callId = asNonEmptyString(record?.callId)
    if (!record || !callId) {
      return { kind: 'error', code: RPC_ERROR.invalidParams, message: RPC_ERROR_MESSAGE[RPC_ERROR.invalidParams] ?? '' }
    }
    const method = asNonEmptyString(record.method) ?? asNonEmptyString(record.tool)
    if (!method) {
      return { kind: 'error', code: RPC_ERROR.invalidParams, message: RPC_ERROR_MESSAGE[RPC_ERROR.invalidParams] ?? '' }
    }
    const handler = this.#handlers.get(method)
    if (!handler) {
      const code = RPC_ERROR.methodNotFound
      return { kind: 'error', code, message: RPC_ERROR_MESSAGE[code] ?? 'method not found or unauthorized' }
    }

    const controller = new AbortController()
    this.#inflight.set(callId, controller)
    try {
      const envelope = await raceWithAbort(runHandler(handler, record.args, callId, controller.signal), controller.signal)
      return { kind: 'result', result: envelope }
    } finally {
      this.#inflight.delete(callId)
    }
  }
}
