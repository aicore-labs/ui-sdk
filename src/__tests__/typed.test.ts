import { describe, expect, it } from 'vitest'
import { RPC_ERROR } from '../errors.js'
import { createExtensionClient } from '../typed.js'
import type { DemoExtensionSchema, WatchChangedEvent } from './typed-fixtures.js'
import { FakeHost, defaultHostAnswer, flush } from './harness.js'
import type { FakeHostOptions, HostAnswer } from './harness.js'

async function connectTyped(options: FakeHostOptions = {}) {
  const host = new FakeHost(options)
  const client = await createExtensionClient<DemoExtensionSchema>({ self: host.window, parent: host.parent })
  return { host, client }
}

/** Untyped facade (`ExtensionSchema` default), used to prove arbitrary names still pass through. */
async function connectOpen(options: FakeHostOptions = {}) {
  const host = new FakeHost(options)
  const client = await createExtensionClient({ self: host.window, parent: host.parent })
  return { host, client }
}

describe('createExtensionClient', () => {
  it('delegates call to the wrapped RPC client', async () => {
    const { host, client } = await connectTyped()

    await expect(client.call('echo', { value: 'hello' })).resolves.toEqual({ value: 'hello' })
    expect(host.sent('echo')[0]?.params).toEqual({ value: 'hello' })
  })

  it('keeps the live theme getter of the wrapped client', async () => {
    const { host, client } = await connectTyped()
    expect(client.theme).toBe('dark')

    host.push({ jsonrpc: '2.0', method: 'host/theme', params: { theme: 'light' } })

    expect(client.theme).toBe('light')
  })

  it('unwraps host/settings.get into the settings object without the {values} envelope', async () => {
    const answer: HostAnswer = (method, params) =>
      method === 'host/settings.get' ? { values: { GREETING: 'hi' } } : defaultHostAnswer(method, params)
    const { host, client } = await connectTyped({ answer })

    await expect(client.settings.get()).resolves.toEqual({ GREETING: 'hi' })
    expect(host.sent('host/settings.get')[0]?.params).toEqual({})
  })

  it('forwards defineTool to the existing tool registry', async () => {
    const { host, client } = await connectTyped()
    client.defineTool('hello', (args) => ({ text: args.name }))

    host.push({
      jsonrpc: '2.0',
      id: 'call-1',
      method: 'ui/tool.call',
      params: { callId: 'call-1', tool: 'hello', method: 'hello', args: { name: 'Ada' } },
    })
    await flush()

    expect(host.replyTo('call-1')).toEqual({ jsonrpc: '2.0', id: 'call-1', result: { result: { text: 'Ada' } } })
  })

  it('forwards on notifications and stops after unsubscribe', async () => {
    const { host, client } = await connectTyped()
    const seen: WatchChangedEvent[] = []
    const off = client.on('watch.changed', (params) => seen.push(params))

    host.push({ jsonrpc: '2.0', method: 'watch.changed', params: { symbol: '600519', price: 12.5 } })
    off()
    host.push({ jsonrpc: '2.0', method: 'watch.changed', params: { symbol: '000001', price: 9.8 } })

    expect(seen).toEqual([{ symbol: '600519', price: 12.5 }])
  })

  it('disposes the wrapped client, rejecting pending and later calls', async () => {
    const { host, client } = await connectTyped({ deferAnswers: true })

    const pending = client.call('echo', { value: 'late' })
    client.dispose()

    await expect(pending).rejects.toMatchObject({ code: RPC_ERROR.cancelled, message: 'client disposed' })
    await expect(client.call('echo', { value: 'later' })).rejects.toMatchObject({ code: RPC_ERROR.cancelled })
    expect(host.ui.closed).toBe(true)
  })

  it('rejects a delegated call the host refuses', async () => {
    const { client } = await connectOpen()

    await expect(client.call('host/secret.read')).rejects.toMatchObject({
      code: RPC_ERROR.methodNotFound,
      message: 'method not found or unauthorized',
    })
  })

  it('answers -32601 for an unknown tool through the wrapped client', async () => {
    const { host } = await connectTyped()

    host.push({
      jsonrpc: '2.0',
      id: 'call-9',
      method: 'ui/tool.call',
      params: { callId: 'call-9', tool: 'missing', method: 'missing', args: {} },
    })
    await flush()

    expect(host.replyTo('call-9')).toEqual({
      jsonrpc: '2.0',
      id: 'call-9',
      error: { code: RPC_ERROR.methodNotFound, message: 'method not found or unauthorized' },
    })
  })
})
