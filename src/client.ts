import { ExtensionError, RPC_ERROR, RPC_ERROR_MESSAGE } from './errors.js'
import { PROTOCOL_VERSION, performHandshake } from './handshake.js'
import type { HostApi, NotifyInput, SettingsApi, StorageApi, ExtensionWindowApi } from './host.js'
import { createHostApi } from './host.js'
import type { LLMApi } from './llm.js'
import { asRecord } from './json.js'
import { RpcClient } from './rpc.js'
import type { RpcCallOptions, RpcResponse } from './rpc.js'
import { ThemeStore } from './theme.js'
import { ToolRegistry } from './tools.js'
import type { ToolHandler } from './tools.js'
import { createParentPort } from './transport.js'
import type { MessagePortLike, ParentWindowLike, WindowLike } from './transport.js'
import type { ExtensionContext } from './types.js'

export const UI_TOOL_CALL_METHOD = 'ui/tool.call'
export const THEME_METHOD = 'host/theme'
export const READY_METHOD = 'ext/ready'
const CANCEL_METHOD = '$/cancel'

export interface ConnectOptions {
  /** Embedding window; defaults to `self.parent`. */
  parent?: ParentWindowLike
  /** The UI window; defaults to the global `window` at call time (keeps the import SSR-safe). */
  self?: WindowLike
  handshakeTimeoutMs?: number
  /** Test seam; defaults to 16 CSPRNG bytes rendered as hex. */
  nonceFactory?: () => string
  requestTimeoutMs?: number
  /** `host/init` reply target origin; `'*'` is acceptable (contract §2). */
  targetOrigin?: string
}

export interface ExtensionClient {
  readonly protocol: 1
  readonly context: ExtensionContext
  readonly theme: string
  readonly storage: StorageApi
  readonly settings: SettingsApi
  readonly llm: LLMApi
  readonly window: ExtensionWindowApi
  call(method: string, params?: unknown, options?: RpcCallOptions): Promise<unknown>
  on(method: string, handler: (params: unknown) => void): () => void
  openExternal(url: string): Promise<void>
  notify(input: NotifyInput): Promise<void>
  defineTool(name: string, handler: ToolHandler): void
  onTheme(handler: (theme: string) => void): () => void
  dispose(): void
}

function requireWindow(): WindowLike {
  const candidate = (globalThis as { window?: WindowLike }).window
  if (!candidate) {
    throw new ExtensionError('NO_WINDOW', 'connect() requires a browser window; pass options.self outside a DOM')
  }
  return candidate
}

function methodNotFoundResponse(): RpcResponse {
  return { error: { code: RPC_ERROR.methodNotFound, message: RPC_ERROR_MESSAGE[RPC_ERROR.methodNotFound] ?? '' } }
}

/** Mirrors the theme and token map on `<html>` so plain CSS can react without extra wiring. */
function applyDocumentTheme(theme: string, tokens: Readonly<Record<string, string>>): void {
  const root = (
    globalThis as {
      document?: {
        documentElement?: {
          dataset?: Record<string, string>
          style?: { setProperty(name: string, value: string): void }
        }
      }
    }
  ).document?.documentElement
  if (!root?.dataset) return
  root.dataset.theme = theme
  root.dataset.agentStudioTheme = theme
  const style = root.style
  if (!style) return
  for (const [name, value] of Object.entries(tokens)) {
    try {
      style.setProperty(name, value)
    } catch {
      // Invalid property names must not break theme updates.
    }
  }
}

/**
 * Handshake, JSON-RPC client, `host/*` wrappers, tool registry and theme state,
 * composed in the order contract §2 requires (`ext/ready` last).
 */
export async function connect(options: ConnectOptions = {}): Promise<ExtensionClient> {
  const self = options.self ?? requireWindow()
  const parent = options.parent ?? self.parent
  if (!parent) {
    throw new ExtensionError(
      'NO_PARENT',
      'connect() requires a parent window; pass options.parent when the UI is not embedded',
    )
  }

  const handshake = await performHandshake({
    self,
    parent,
    timeoutMs: options.handshakeTimeoutMs,
    nonceFactory: options.nonceFactory,
    targetOrigin: options.targetOrigin,
  })

  const port: MessagePortLike =
    handshake.port ??
    createParentPort(self, parent, options.targetOrigin === undefined ? {} : { targetOrigin: options.targetOrigin })
  const rpc = new RpcClient(
    options.requestTimeoutMs === undefined ? { port } : { port, defaultTimeoutMs: options.requestTimeoutMs },
  )
  const theme = new ThemeStore(handshake.context.host?.theme)
  // Mirror the handshake theme immediately so a light host never paints dark
  // while waiting for the first `host/theme` notification.
  applyDocumentTheme(theme.theme, theme.tokens)
  const tools = new ToolRegistry()
  const host: HostApi = createHostApi(rpc)

  rpc.on(THEME_METHOD, (params) => {
    if (theme.apply(params)) applyDocumentTheme(theme.theme, theme.tokens)
  })
  rpc.on(CANCEL_METHOD, (params) => {
    const callId = asRecord(params)?.id
    if (typeof callId === 'string') tools.cancel(callId)
  })
  rpc.onRequest(async (method, params) => {
    if (method !== UI_TOOL_CALL_METHOD) return methodNotFoundResponse()
    const outcome = await tools.dispatch(params)
    return outcome.kind === 'result'
      ? { result: outcome.result }
      : { error: { code: outcome.code, message: outcome.message } }
  })

  rpc.start()
  rpc.notify(READY_METHOD)

  return {
    protocol: PROTOCOL_VERSION,
    context: handshake.context,
    get theme() {
      return theme.theme
    },
    storage: host.storage,
    settings: host.settings,
    llm: host.llm,
    window: host.window,
    call: (method, params, callOptions) => rpc.call(method, params, callOptions),
    on: (method, handler) => rpc.on(method, handler),
    openExternal: (url) => host.openExternal(url),
    notify: (input) => host.notify(input),
    defineTool: (name, handler) => tools.define(name, handler),
    onTheme: (handler) => theme.on(handler),
    dispose: () => {
      tools.cancelAll()
      theme.dispose()
      rpc.dispose()
    },
  }
}
