import { describe, expect, it } from 'vitest'
import { RPC_ERROR } from '../errors.js'
import { RpcClient } from '../rpc.js'
import { FakePort, flush } from './harness.js'

type Responder = (frame: Record<string, unknown>) => Record<string, unknown> | undefined

interface Sandbox {
  rpc: RpcClient
  ui: FakePort
  host: FakePort
  sent: Record<string, unknown>[]
  respond(handler: Responder): void
}

function createSandbox(defaultTimeoutMs = 1000): Sandbox {
  const [ui, host] = FakePort.pair()
  const rpc = new RpcClient({ port: ui, defaultTimeoutMs })
  const sent: Record<string, unknown>[] = []
  let responder: Responder | undefined

  host.addEventListener('message', (event) => {
    const frame = event.data as Record<string, unknown>
    sent.push(frame)
    if (typeof frame.method !== 'string' || frame.id === undefined) return
    const response = responder?.(frame)
    if (response) host.postMessage(response)
  })
  rpc.start()

  return { rpc, ui, host, sent, respond: (handler) => { responder = handler } }
}

const echoReply: Responder = (frame) => ({ jsonrpc: '2.0', id: frame.id, result: frame.params })

describe('RpcClient', () => {
  it('posts a JSON-RPC request and resolves the matching result', async () => {
    const sandbox = createSandbox()
    sandbox.respond(echoReply)

    await expect(sandbox.rpc.call('echo', { value: 'hello' })).resolves.toEqual({ value: 'hello' })
    expect(sandbox.sent).toEqual([{ jsonrpc: '2.0', id: 1, method: 'echo', params: { value: 'hello' } }])
  })

  it('omits params when the caller passes none', async () => {
    const sandbox = createSandbox()
    sandbox.respond(() => ({ jsonrpc: '2.0', id: 1, result: 'ok' }))

    await expect(sandbox.rpc.call('ping')).resolves.toBe('ok')
    expect(sandbox.sent[0]).toEqual({ jsonrpc: '2.0', id: 1, method: 'ping' })
  })

  it('rejects with -32001 when the host never answers', async () => {
    const sandbox = createSandbox(20)

    await expect(sandbox.rpc.call('slow')).rejects.toMatchObject({
      code: RPC_ERROR.timeout,
      message: 'timeout',
    })
  })

  it('sends $/cancel and rejects with -32002 when the caller aborts', async () => {
    const sandbox = createSandbox(5000)
    const controller = new AbortController()

    const pending = sandbox.rpc.call('slow', { step: 1 }, { signal: controller.signal })
    controller.abort()

    await expect(pending).rejects.toMatchObject({ code: RPC_ERROR.cancelled, message: 'cancelled' })
    expect(sandbox.sent.map((frame) => frame.method)).toEqual(['slow', '$/cancel'])
    expect(sandbox.sent[1]?.params).toEqual({ id: 1 })
  })

  it('rejects a pre-aborted call without touching the port', async () => {
    const sandbox = createSandbox()
    const controller = new AbortController()
    controller.abort()

    await expect(sandbox.rpc.call('echo', {}, { signal: controller.signal })).rejects.toMatchObject({
      code: RPC_ERROR.cancelled,
    })
    expect(sandbox.sent).toHaveLength(0)
  })

  it('rejects a pending call when the host sends $/cancel', async () => {
    const sandbox = createSandbox(5000)
    const pending = sandbox.rpc.call('slow')

    sandbox.host.postMessage({ jsonrpc: '2.0', method: '$/cancel', params: { id: 1 } })

    await expect(pending).rejects.toMatchObject({ code: RPC_ERROR.cancelled })
  })

  it('surfaces a JSON-RPC error response as an ExtensionError', async () => {
    const sandbox = createSandbox()
    sandbox.respond(() => ({
      jsonrpc: '2.0',
      id: 1,
      error: { code: RPC_ERROR.methodNotFound, message: 'method not found or unauthorized' },
    }))

    await expect(sandbox.rpc.call('host/secret.read')).rejects.toMatchObject({
      code: -32601,
      message: 'method not found or unauthorized',
    })
  })

  it('maps a malformed error object to -32603', async () => {
    const sandbox = createSandbox()
    sandbox.respond(() => ({ jsonrpc: '2.0', id: 1, error: { code: 'nope' } }))

    await expect(sandbox.rpc.call('echo')).rejects.toMatchObject({
      code: RPC_ERROR.internal,
      message: 'malformed JSON-RPC error',
    })
  })

  it('rejects every pending call on dispose and refuses new ones', async () => {
    const sandbox = createSandbox(5000)
    const pending = sandbox.rpc.call('slow')

    sandbox.rpc.dispose()

    await expect(pending).rejects.toMatchObject({ code: RPC_ERROR.cancelled, message: 'client disposed' })
    await expect(sandbox.rpc.call('slow')).rejects.toMatchObject({ code: RPC_ERROR.cancelled })
    expect(sandbox.ui.closed).toBe(true)
  })

  it('notifies registered handlers until they unsubscribe', () => {
    const sandbox = createSandbox()
    const seen: unknown[] = []
    const off = sandbox.rpc.on('host/theme', (params) => seen.push(params))

    sandbox.host.postMessage({ jsonrpc: '2.0', method: 'host/theme', params: { theme: 'light' } })
    off()
    sandbox.host.postMessage({ jsonrpc: '2.0', method: 'host/theme', params: { theme: 'dark' } })

    expect(seen).toEqual([{ theme: 'light' }])
  })

  it('answers an inbound request with -32601 when no handler is installed', async () => {
    const sandbox = createSandbox()
    sandbox.host.postMessage({ jsonrpc: '2.0', id: 'call-1', method: 'ui/tool.call', params: {} })
    await flush()

    expect(sandbox.sent).toContainEqual({
      jsonrpc: '2.0',
      id: 'call-1',
      error: { code: RPC_ERROR.methodNotFound, message: 'method not found or unauthorized' },
    })
  })

  it('answers -32603 when an inbound request handler throws', async () => {
    const sandbox = createSandbox()
    sandbox.rpc.onRequest(() => {
      throw new Error('boom')
    })

    sandbox.host.postMessage({ jsonrpc: '2.0', id: 'call-2', method: 'ui/tool.call', params: {} })
    await flush()

    expect(sandbox.sent).toContainEqual({
      jsonrpc: '2.0',
      id: 'call-2',
      error: { code: RPC_ERROR.internal, message: 'boom' },
    })
  })

  it('routes inbound requests to the installed handler', async () => {
    const sandbox = createSandbox()
    sandbox.rpc.onRequest((method, params) => ({ result: { method, params } }))

    sandbox.host.postMessage({ jsonrpc: '2.0', id: 7, method: 'ui/tool.call', params: { callId: 'c' } })
    await flush()

    expect(sandbox.sent).toContainEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { method: 'ui/tool.call', params: { callId: 'c' } },
    })
  })

  it('rejects an empty method name with -32600 and keeps working afterwards', async () => {
    const sandbox = createSandbox()
    sandbox.respond(echoReply)

    await expect(sandbox.rpc.call('')).rejects.toMatchObject({ code: RPC_ERROR.invalidRequest })
    sandbox.host.postMessage({ jsonrpc: '2.0', id: 1, result: 'noise' })
    sandbox.host.postMessage({ notJsonRpc: true })

    await expect(sandbox.rpc.call('echo', { ok: true })).resolves.toEqual({ ok: true })
    expect(sandbox.sent).toHaveLength(1)
  })
})
