/**
 * Public barrel of `@aicore-labs/ui-sdk`.
 *
 * R1b note: this file intentionally re-exports more than eight symbols — it is the
 * package's single public surface and holds no logic; every owner file next to it
 * exposes one concern (protocol types, errors, transport, rpc, handshake, host,
 * tools, theme, client).
 */
export { connect, READY_METHOD, THEME_METHOD, UI_TOOL_CALL_METHOD } from './client.js'
export type { ConnectOptions, ExtensionClient } from './client.js'
export {
  ExtensionError,
  RPC_ERROR,
  RPC_ERROR_MESSAGE,
  asExtensionError,
  isExtensionError,
  isReservedErrorCode,
} from './errors.js'
export {
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  HELLO_METHOD,
  INIT_METHOD,
  PROTOCOL_VERSION,
  performHandshake,
  randomNonce,
} from './handshake.js'
export type { HandshakeOptions, HandshakeResult } from './handshake.js'
export { HOST_METHODS, HOST_METHOD_NAMES, createHostApi } from './host.js'
export { LLM_CHAT_TIMEOUT_MS, LLM_METHODS, createLLMApi } from './llm.js'
export type {
  LLMApi,
  LLMCaller,
  LLMChatRequest,
  LLMChatResult,
  LLMLimits,
  LLMMessage,
  LLMModel,
  LLMModels,
  LLMUsage,
} from './llm.js'
export type {
  ExtensionWindowApi,
  HostApi,
  HostCaller,
  NotifyInput,
  SettingsApi,
  StorageApi,
  WindowStateApi,
} from './host.js'
export { DEFAULT_REQUEST_TIMEOUT_MS, RpcClient } from './rpc.js'
export type {
  JsonRpcId,
  RpcCallOptions,
  RpcClientOptions,
  RpcErrorObject,
  RpcRequestHandler,
  RpcResponse,
} from './rpc.js'
export { SCHEMA_VERSION } from './schema.js'
export type { EventName, ExtensionSchema, MethodName, SchemaOf, SchemaShape, SettingsOf, ToolName } from './schema.js'
export { ThemeStore } from './theme.js'
export type { ThemeHandler, ThemeTokens } from './theme.js'
export { ToolRegistry } from './tools.js'
export type { ToolCallContext, ToolCallError, ToolDispatch, ToolHandler, ToolResultEnvelope } from './tools.js'
export { createParentPort } from './transport.js'
export type {
  MessageEventLike,
  MessageListener,
  MessagePortLike,
  ParentPortOptions,
  ParentWindowLike,
  WindowLike,
} from './transport.js'
export { createExtensionClient } from './typed.js'
export type { TypedExtensionClient } from './typed.js'
export type { ExtensionContext, ExtensionErrorShape, HostTheme, UiToolCallParams } from './types.js'
