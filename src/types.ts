/**
 * Payload types of as-ext protocol v1, frozen by `protocol/as-ext-v1.md`.
 * Only the shapes a UI consumes are modelled here.
 */

export interface ExtensionIdentity {
  /** Extension id from the manifest. */
  id: string
  /** Active extension version. */
  version: string
}

export interface HostInfo {
  version: string
  /** BCP-47-ish locale used by the host. */
  locale: string
  /** `dark` / `light` at handshake time. */
  theme: string
}

export interface WindowInfo {
  mode: 'embedded' | 'window'
  /** Unique per UI instance, used to correlate calls. */
  instanceId: string
}

export interface ExtensionService {
  /** Loopback URL including the service path. */
  url: string
  /** Per-launch token, also injected as `AGENT_STUDIO_EXTENSION_TOKEN`. */
  token: string
}

/** `host/init.params.context`, matching Go `uibridge.InitContext`. */
export interface ExtensionContext {
  extension: ExtensionIdentity
  host: HostInfo
  window: WindowInfo
  /** Present only when a local service reported `service.ready`. */
  service?: ExtensionService
  /** Non-secret setting values only. */
  settings?: Record<string, unknown>
}

/** Themes the host currently assigns; the SDK keeps the raw string for forward compatibility. */
export type HostTheme = 'dark' | 'light'

/** `ui/tool.call.params`. */
export interface UiToolCallParams {
  /** Host-generated call identity, unique per extension instance. */
  callId: string
  /** Manifest tool name (`agent.tools[].name`). */
  tool: string
  /** UI handler method from `agent.tools[].handler.method`. */
  method: string
  /** Tool arguments, already validated against `inputSchema`. */
  args: unknown
}

/** Serialisable form of an {@link ExtensionError}. */
export interface ExtensionErrorShape {
  code: number | string
  message: string
  data?: unknown
}
