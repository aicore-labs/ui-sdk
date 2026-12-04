import { describe, expect, it } from 'vitest'
import { connect } from '../client.js'
import { ExtensionError, RPC_ERROR } from '../errors.js'
import { FakeWindow, DEFAULT_CONTEXT, connectHarness, flush } from './harness.js'

describe('connect', () => {
  it('completes the handshake and sends ext/ready on the port', async () => {
    const { host, client } = await connectHarness()

    expect(client.protocol).toBe(1)
    expect(client.context).toEqual(DEFAULT_CONTEXT)
    expect(client.theme).toBe('dark')
    expect(host.hellos).toHaveLength(1)
    expect(host.hellos[0]?.params).toMatchObject({ protocol: 1 })
    expect((host.hellos[0]?.params as { nonce?: string })?.nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(host.sent('ext/ready')).toEqual([{ jsonrpc: '2.0', method: 'ext/ready' }])
    expect(host.ui.started).toBe(true)
  })

  it('round-trips a call through the port', async () => {
    const { client } = await connectHarness()

    await expect(client.call('echo', { value: 'hello' })).resolves.toEqual({ value: 'hello' })
  })

  it('mirrors the handshake theme before the first host/theme push', async () => {
    document.documentElement.dataset.theme = ''
    await connectHarness()

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.agentStudioTheme).toBe('dark')
  })

  it('applies host/theme notifications to state, handlers and the document', async () => {
    const { host, client } = await connectHarness()
    const seen: string[] = []
    const off = client.onTheme((theme) => seen.push(theme))

    host.push({
      jsonrpc: '2.0',
      method: 'host/theme',
      params: {
        theme: 'light',
        locale: 'en-US',
        tokens: { '--color-background-primary': '#ffffff', 'not-a-token': 'x' },
      },
    })

    expect(client.theme).toBe('light')
    expect(seen).toEqual(['light'])
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.agentStudioTheme).toBe('light')
    expect(document.documentElement.style.getPropertyValue('--color-background-primary')).toBe(
      '#ffffff',
    )
    expect(document.documentElement.style.getPropertyValue('not-a-token')).toBe('')

    off()
    host.push({ jsonrpc: '2.0', method: 'host/theme', params: { theme: 'dark' } })
    expect(client.theme).toBe('dark')
    expect(seen).toEqual(['light'])
  })

  it('answers ui/tool.call with the contract {result} envelope', async () => {
    const { host, client } = await connectHarness()
    client.defineTool('chart.select', (args) => ({ selected: (args as { symbol: string }).symbol }))

    host.push({
      jsonrpc: '2.0',
      id: 'call-42',
      method: 'ui/tool.call',
      params: { callId: 'call-42', tool: 'chart.select', method: 'chart.select', args: { symbol: '600519' } },
    })
    await flush()

    expect(host.replyTo('call-42')).toEqual({
      jsonrpc: '2.0',
      id: 'call-42',
      result: { result: { selected: '600519' } },
    })
  })

  it('answers -32601 for a tool the UI never defined', async () => {
    const { host } = await connectHarness()

    host.push({
      jsonrpc: '2.0',
      id: 'call-43',
      method: 'ui/tool.call',
      params: { callId: 'call-43', tool: 'missing', method: 'missing', args: {} },
    })
    await flush()

    expect(host.replyTo('call-43')).toEqual({
      jsonrpc: '2.0',
      id: 'call-43',
      error: { code: RPC_ERROR.methodNotFound, message: 'method not found or unauthorized' },
    })
  })

  it('returns a business-failure result when the tool handler throws', async () => {
    const { host, client } = await connectHarness()
    client.defineTool('chart.select', () => {
      throw new Error('no data')
    })

    host.push({
      jsonrpc: '2.0',
      id: 'call-44',
      method: 'ui/tool.call',
      params: { callId: 'call-44', tool: 'chart.select', method: 'chart.select', args: {} },
    })
    await flush()

    expect(host.replyTo('call-44')).toEqual({
      jsonrpc: '2.0',
      id: 'call-44',
      result: { ok: false, error: { code: 'TOOL_ERROR', message: 'no data' } },
    })
  })

  it('aborts a running tool and answers cancelled on $/cancel', async () => {
    const { host, client } = await connectHarness()
    let observed: AbortSignal | undefined
    client.defineTool('chart.select', (_args, ctx) => {
      observed = ctx.signal
      return new Promise(() => {})
    })

    host.push({
      jsonrpc: '2.0',
      id: 'call-45',
      method: 'ui/tool.call',
      params: { callId: 'call-45', tool: 'chart.select', method: 'chart.select', args: {} },
    })
    await flush()
    host.push({ jsonrpc: '2.0', method: '$/cancel', params: { id: 'call-45' } })
    await flush()

    expect(observed?.aborted).toBe(true)
    expect(host.replyTo('call-45')).toEqual({
      jsonrpc: '2.0',
      id: 'call-45',
      result: { ok: false, error: { code: 'CANCELLED', message: 'tool call cancelled' } },
    })
  })

  it('surfaces an unauthorized host method as -32601', async () => {
    const { client } = await connectHarness()

    await expect(client.call('host/secret.read')).rejects.toMatchObject({
      code: RPC_ERROR.methodNotFound,
      message: 'method not found or unauthorized',
    })
  })

  it('rejects with HANDSHAKE_TIMEOUT when the host echoes a foreign nonce', async () => {
    await expect(
      connectHarness({ nonceEcho: 'wrong', connectOptions: { handshakeTimeoutMs: 60 } }),
    ).rejects.toMatchObject({ code: 'HANDSHAKE_TIMEOUT' })
  })

  it('rejects when the window has no parent to talk to', async () => {
    const self = new FakeWindow()

    await expect(connect({ self })).rejects.toMatchObject({ code: 'NO_PARENT' })
  })

  it('rejects pending calls on dispose and refuses later calls', async () => {
    const { host, client } = await connectHarness({ deferAnswers: true })

    const pending = client.call('echo', { value: 1 })
    client.dispose()

    await expect(pending).rejects.toMatchObject({ code: RPC_ERROR.cancelled, message: 'client disposed' })
    await expect(client.call('echo')).rejects.toMatchObject({ code: RPC_ERROR.cancelled })
    expect(host.ui.closed).toBe(true)
  })

  it('honours a per-call timeout', async () => {
    const { client } = await connectHarness({ deferAnswers: true })

    await expect(client.call('echo', {}, { timeoutMs: 20 })).rejects.toMatchObject({ code: RPC_ERROR.timeout })
  })

  it('falls back to window.parent.postMessage when no port is transferred', async () => {
    const { host, client } = await connectHarness({ transferPort: false })

    expect(host.parent.posted.map((entry) => entry.message.method)).toEqual(['ext/hello', 'ext/ready'])
    await expect(client.call('echo', { n: 1 })).resolves.toEqual({ n: 1 })
    expect(host.sent('echo')).toHaveLength(1)
  })

  it('stops delivering notifications after unsubscribe', async () => {
    const { host, client } = await connectHarness()
    const seen: unknown[] = []
    const off = client.on('host/service', (params) => seen.push(params))

    host.push({ jsonrpc: '2.0', method: 'host/service', params: { url: 'ws://127.0.0.1:1/a' } })
    off()
    host.push({ jsonrpc: '2.0', method: 'host/service', params: { url: 'ws://127.0.0.1:1/b' } })

    expect(seen).toEqual([{ url: 'ws://127.0.0.1:1/a' }])
  })

  it('rejects with an ExtensionError instance, not a bare object', async () => {
    const { client } = await connectHarness()

    const failure = await client.call('host/secret.read').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ExtensionError)
  })
})
