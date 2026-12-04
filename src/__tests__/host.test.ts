import { describe, expect, it } from 'vitest'
import { ExtensionError, RPC_ERROR } from '../errors.js'
import { HOST_METHODS, createHostApi } from '../host.js'
import type { HostCaller } from '../host.js'

interface Recorder {
  caller: HostCaller
  calls: { method: string; params: unknown }[]
}

function createCaller(results: Record<string, unknown> = {}): Recorder {
  const calls: { method: string; params: unknown }[] = []
  const caller: HostCaller = {
    async call(method, params) {
      calls.push({ method, params })
      if (!(method in results)) return { ok: true }
      const value = results[method]
      if (value instanceof Error) throw value
      return value
    },
  }
  return { caller, calls }
}

describe('createHostApi', () => {
  it('sends {key} to host/storage.get and unwraps the value', async () => {
    const { caller, calls } = createCaller({ [HOST_METHODS.storageGet]: { value: 'watchlist' } })
    const api = createHostApi(caller)

    await expect(api.storage.get('watchlist')).resolves.toBe('watchlist')
    expect(calls).toEqual([{ method: 'host/storage.get', params: { key: 'watchlist' } }])
  })

  it('treats a missing or non-string stored value as null', async () => {
    const missing = createCaller({ [HOST_METHODS.storageGet]: { value: null } })
    await expect(createHostApi(missing.caller).storage.get('absent')).resolves.toBeNull()

    const malformed = createCaller({ [HOST_METHODS.storageGet]: { value: 42 } })
    await expect(createHostApi(malformed.caller).storage.get('bad')).resolves.toBeNull()
  })

  it('sends the documented storage.set and storage.delete payloads', async () => {
    const { caller, calls } = createCaller()
    const api = createHostApi(caller)

    await api.storage.set('key', 'value')
    await api.storage.delete('key')

    expect(calls).toEqual([
      { method: 'host/storage.set', params: { key: 'key', value: 'value' } },
      { method: 'host/storage.delete', params: { key: 'key' } },
    ])
  })

  it('rejects a storage mutation the host did not confirm', async () => {
    const { caller } = createCaller({ [HOST_METHODS.storageSet]: { ok: false } })

    await expect(createHostApi(caller).storage.set('key', 'value')).rejects.toMatchObject({
      code: RPC_ERROR.internal,
    })
  })

  it('sends openExternal and notification payloads, omitting an empty body', async () => {
    const { caller, calls } = createCaller()
    const api = createHostApi(caller)

    await api.openExternal('https://example.com/docs')
    await api.notify({ title: 'Build finished' })
    await api.notify({ title: 'Build failed', body: 'see logs' })

    expect(calls).toEqual([
      { method: 'host/openExternal', params: { url: 'https://example.com/docs' } },
      { method: 'host/notifications.show', params: { title: 'Build finished' } },
      { method: 'host/notifications.show', params: { title: 'Build failed', body: 'see logs' } },
    ])
  })

  it('surfaces an unauthorized host method as -32601', async () => {
    const { caller } = createCaller({
      [HOST_METHODS.notificationsShow]: new ExtensionError(RPC_ERROR.methodNotFound, 'method not found or unauthorized'),
    })

    await expect(createHostApi(caller).notify({ title: 'nope' })).rejects.toMatchObject({
      code: -32601,
      message: 'method not found or unauthorized',
    })
  })

  it('reports popout and dock modes', async () => {
    const { caller, calls } = createCaller({
      [HOST_METHODS.windowPopout]: { mode: 'window' },
      [HOST_METHODS.windowDock]: { mode: 'embedded' },
    })
    const api = createHostApi(caller)

    await expect(api.window.popout()).resolves.toBe('window')
    await expect(api.window.dock()).resolves.toBe('embedded')
    expect(calls.map((entry) => entry.params)).toEqual([{}, {}])
  })

  it('rejects invalid window modes', async () => {
    const popout = createCaller({ [HOST_METHODS.windowPopout]: { mode: 'fullscreen' } })
    await expect(createHostApi(popout.caller).window.popout()).rejects.toMatchObject({ code: RPC_ERROR.internal })

    const dock = createCaller({ [HOST_METHODS.windowDock]: { mode: 'window' } })
    await expect(createHostApi(dock.caller).window.dock()).rejects.toMatchObject({ code: RPC_ERROR.internal })
  })

  it('unwraps settings values and forwards an optional key', async () => {
    const { caller, calls } = createCaller({ [HOST_METHODS.settingsGet]: { values: { REFRESH_MS: 500 } } })
    const api = createHostApi(caller)

    await expect(api.settings.get()).resolves.toEqual({ REFRESH_MS: 500 })
    await api.settings.get('REFRESH_MS')

    expect(calls).toEqual([
      { method: 'host/settings.get', params: {} },
      { method: 'host/settings.get', params: { key: 'REFRESH_MS' } },
    ])
  })

  it('rejects settings responses without a values object', async () => {
    const { caller } = createCaller({ [HOST_METHODS.settingsGet]: { values: null } })

    await expect(createHostApi(caller).settings.get()).rejects.toMatchObject({ code: RPC_ERROR.internal })
  })

  it('round-trips window state through get and set', async () => {
    const { caller, calls } = createCaller({
      [HOST_METHODS.windowStateGet]: { state: { scroll: 12 } },
      [HOST_METHODS.windowStateSet]: { ok: true },
    })
    const api = createHostApi(caller)

    await expect(api.window.state.get()).resolves.toEqual({ scroll: 12 })
    await api.window.state.set({ scroll: 0 })

    expect(calls).toEqual([
      { method: 'host/window.state.get', params: {} },
      { method: 'host/window.state.set', params: { state: { scroll: 0 } } },
    ])
  })

  it('rejects state responses that omit the state field', async () => {
    const { caller } = createCaller({ [HOST_METHODS.windowStateGet]: { ok: true } })

    await expect(createHostApi(caller).window.state.get()).rejects.toMatchObject({ code: RPC_ERROR.internal })
  })
})
