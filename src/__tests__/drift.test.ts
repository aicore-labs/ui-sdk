import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { READY_METHOD, THEME_METHOD, UI_TOOL_CALL_METHOD } from '../client.js'
import type { ExtensionClient } from '../client.js'
import { HELLO_METHOD, INIT_METHOD, PROTOCOL_VERSION } from '../handshake.js'
import { HOST_METHOD_NAMES } from '../host.js'
import { connectHarness } from './harness.js'

interface ProtocolMethods {
  protocol: number
  handshake: Record<string, string>
  uiToHost: { method: string; permission: string }[]
  hostToUI: { method: string }[]
}

function protocolFile(): string {
  const candidates = [
    resolve(process.cwd(), '..', '..', '..', 'protocol', 'methods.json'),
    resolve(process.cwd(), 'protocol', 'methods.json'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(`protocol/methods.json not found from ${process.cwd()}`)
}

const protocol = JSON.parse(readFileSync(protocolFile(), 'utf8')) as ProtocolMethods

/** One driver per `uiToHost` method: a missing entry fails the drift guard. */
const drivers: Record<string, (client: ExtensionClient) => Promise<unknown>> = {
  'host/storage.get': (client) => client.storage.get('watchlist'),
  'host/storage.set': (client) => client.storage.set('watchlist', '[]'),
  'host/storage.delete': (client) => client.storage.delete('watchlist'),
  'host/openExternal': (client) => client.openExternal('https://example.com'),
  'host/notifications.show': (client) => client.notify({ title: 'hello' }),
  'host/window.popout': (client) => client.window.popout(),
  'host/window.dock': (client) => client.window.dock(),
  'host/settings.get': (client) => client.settings.get(),
  'host/window.state.get': (client) => client.window.state.get(),
  'host/window.state.set': (client) => client.window.state.set({ scroll: 0 }),
  'host/llm.models': (client) => client.llm.models(),
  'host/llm.chat': (client) =>
    client.llm.chat({ messages: [{ role: 'user', content: 'hello' }] }),
}

describe('methods.json drift guard', () => {
  it('exposes every protocol uiToHost method on the client', async () => {
    const expected = protocol.uiToHost.map((entry) => entry.method).sort()
    expect([...HOST_METHOD_NAMES].sort()).toEqual(expected)
    expect(Object.keys(drivers).sort()).toEqual(expected)

    const { host, client } = await connectHarness()
    for (const method of expected) await drivers[method]?.(client)

    const called = host.frames
      .map((frame) => frame.method)
      .filter((method): method is string => typeof method === 'string' && method.startsWith('host/'))
    expect([...new Set(called)].sort()).toEqual(expected)
  })

  it('keeps the handshake and host→UI names in sync with the protocol', () => {
    expect(protocol.protocol).toBe(PROTOCOL_VERSION)
    expect(protocol.handshake).toMatchObject({
      hello: HELLO_METHOD,
      init: INIT_METHOD,
      ready: READY_METHOD,
      theme: THEME_METHOD,
    })
    expect(protocol.hostToUI.map((entry) => entry.method)).toEqual([UI_TOOL_CALL_METHOD])
  })
})
