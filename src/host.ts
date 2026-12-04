/**
 * `host/*` capability wrappers (contract §4, payloads in `host-api.md` §4).
 *
 * R1b note: the public exports exceed eight on purpose — they are one cohesive
 * capability table: the method-name constants, the factory, and the interfaces that
 * factory returns. Splitting the interfaces away would create a global type bucket.
 */
import { ExtensionError, RPC_ERROR } from './errors.js'
import { asRecord } from './json.js'
import { createLLMApi } from './llm.js'
import type { LLMApi } from './llm.js'
import type { RpcCallOptions } from './rpc.js'

/** Exactly the `uiToHost` set of `protocol/methods.json`. */
export const HOST_METHODS = {
  storageGet: 'host/storage.get',
  storageSet: 'host/storage.set',
  storageDelete: 'host/storage.delete',
  openExternal: 'host/openExternal',
  notificationsShow: 'host/notifications.show',
  windowPopout: 'host/window.popout',
  windowDock: 'host/window.dock',
  settingsGet: 'host/settings.get',
  windowStateGet: 'host/window.state.get',
  windowStateSet: 'host/window.state.set',
  llmModels: 'host/llm.models',
  llmChat: 'host/llm.chat',
} as const

export const HOST_METHOD_NAMES: readonly string[] = Object.values(HOST_METHODS)

export interface HostCaller {
  call(method: string, params?: unknown, options?: RpcCallOptions): Promise<unknown>
}

export interface StorageApi {
  /** `host/storage.get` → `{value:string|null}`. */
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export interface SettingsApi {
  /** `host/settings.get` → `{values}`; secrets never appear here. */
  get(key?: string): Promise<Record<string, unknown>>
}

export interface WindowStateApi {
  /** `host/window.state.get` → `{state}`. */
  get(): Promise<unknown>
  /** `host/window.state.set` with `{state}`. */
  set(state: unknown): Promise<void>
}

export interface ExtensionWindowApi {
  popout(): Promise<'window' | 'embedded'>
  dock(): Promise<'embedded'>
  state: WindowStateApi
}

export interface NotifyInput {
  title: string
  body?: string
}

export interface HostApi {
  storage: StorageApi
  settings: SettingsApi
  llm: LLMApi
  openExternal(url: string): Promise<void>
  notify(input: NotifyInput): Promise<void>
  window: ExtensionWindowApi
}

function requireOk(method: string, result: unknown): void {
  if (asRecord(result)?.ok === true) return
  throw new ExtensionError(RPC_ERROR.internal, `${method} did not answer {ok:true}`)
}

function readMode(method: string, result: unknown): 'window' | 'embedded' {
  const mode = asRecord(result)?.mode
  if (mode === 'window' || mode === 'embedded') return mode
  throw new ExtensionError(RPC_ERROR.internal, `${method} did not answer a valid mode`)
}

/** Typed wrappers over the `host/*` capabilities of contract §4 / `host-api.md` §4. */
export function createHostApi(caller: HostCaller): HostApi {
  const storage: StorageApi = {
    async get(key) {
      const result = asRecord(await caller.call(HOST_METHODS.storageGet, { key }))
      const value = result?.value
      return typeof value === 'string' ? value : null
    },
    async set(key, value) {
      requireOk(HOST_METHODS.storageSet, await caller.call(HOST_METHODS.storageSet, { key, value }))
    },
    async delete(key) {
      requireOk(HOST_METHODS.storageDelete, await caller.call(HOST_METHODS.storageDelete, { key }))
    },
  }

  const settings: SettingsApi = {
    async get(key) {
      const result = asRecord(await caller.call(HOST_METHODS.settingsGet, key === undefined ? {} : { key }))
      const values = asRecord(result?.values)
      if (!values) throw new ExtensionError(RPC_ERROR.internal, 'host/settings.get did not answer {values}')
      return values
    },
  }

  const state: WindowStateApi = {
    async get() {
      const result = asRecord(await caller.call(HOST_METHODS.windowStateGet, {}))
      if (!result || !('state' in result)) {
        throw new ExtensionError(RPC_ERROR.internal, 'host/window.state.get did not answer {state}')
      }
      return result.state ?? null
    },
    async set(next) {
      requireOk(HOST_METHODS.windowStateSet, await caller.call(HOST_METHODS.windowStateSet, { state: next }))
    },
  }

  const windowApi: ExtensionWindowApi = {
    async popout() {
      return readMode(HOST_METHODS.windowPopout, await caller.call(HOST_METHODS.windowPopout, {}))
    },
    async dock() {
      const mode = readMode(HOST_METHODS.windowDock, await caller.call(HOST_METHODS.windowDock, {}))
      if (mode !== 'embedded') {
        throw new ExtensionError(RPC_ERROR.internal, 'host/window.dock answered window mode')
      }
      return 'embedded'
    },
    state,
  }

  return {
    storage,
    settings,
    llm: createLLMApi(caller),
    window: windowApi,
    async openExternal(url) {
      requireOk(HOST_METHODS.openExternal, await caller.call(HOST_METHODS.openExternal, { url }))
    },
    async notify(input) {
      const params: Record<string, unknown> = { title: input.title }
      if (input.body !== undefined) params.body = input.body
      requireOk(HOST_METHODS.notificationsShow, await caller.call(HOST_METHODS.notificationsShow, params))
    },
  }
}
