import { describe, expect, it } from 'vitest'
import { ExtensionError, RPC_ERROR } from '../errors.js'
import { ToolRegistry } from '../tools.js'
import type { ToolHandler } from '../tools.js'

function callParams(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { callId: 'call-1', tool: 'chart.select', method: 'chart.select', args: { symbol: '600519' }, ...overrides }
}

describe('ToolRegistry', () => {
  it('runs a registered handler and returns the {result} envelope', async () => {
    const tools = new ToolRegistry()
    tools.define('chart.select', (args, ctx) => ({ selected: args, callId: ctx.callId }))

    await expect(tools.dispatch(callParams())).resolves.toEqual({
      kind: 'result',
      result: { result: { selected: { symbol: '600519' }, callId: 'call-1' } },
    })
  })

  it('looks a handler up by tool name when params.method is absent', async () => {
    const tools = new ToolRegistry()
    tools.define('chart.select', () => 'ok')

    await expect(tools.dispatch({ callId: 'c1', tool: 'chart.select', args: {} })).resolves.toEqual({
      kind: 'result',
      result: { result: 'ok' },
    })
  })

  it('answers -32601 for an unknown tool', async () => {
    const tools = new ToolRegistry()

    await expect(tools.dispatch(callParams({ method: 'nope', tool: 'nope' }))).resolves.toEqual({
      kind: 'error',
      code: RPC_ERROR.methodNotFound,
      message: 'method not found or unauthorized',
    })
  })

  it('turns a handler throw into a business-failure result', async () => {
    const tools = new ToolRegistry()
    tools.define('chart.select', () => {
      throw new Error('kaboom')
    })

    await expect(tools.dispatch(callParams())).resolves.toEqual({
      kind: 'result',
      result: { ok: false, error: { code: 'TOOL_ERROR', message: 'kaboom' } },
    })
  })

  it('keeps business error codes and data, but collapses reserved protocol codes', async () => {
    const tools = new ToolRegistry()
    tools.define('quota', () => {
      throw new ExtensionError(-32010, 'quota exceeded', { reason: 'q' })
    })
    tools.define('reserved', () => {
      throw new ExtensionError(RPC_ERROR.timeout, 'should not leak')
    })

    await expect(tools.dispatch(callParams({ method: 'quota', tool: 'quota' }))).resolves.toEqual({
      kind: 'result',
      result: { ok: false, error: { code: -32010, message: 'quota exceeded', data: { reason: 'q' } } },
    })
    await expect(tools.dispatch(callParams({ method: 'reserved', tool: 'reserved' }))).resolves.toEqual({
      kind: 'result',
      result: { ok: false, error: { code: 'TOOL_ERROR', message: 'should not leak' } },
    })
  })

  it('rejects params without a callId or a handler name as -32602', async () => {
    const tools = new ToolRegistry()
    tools.define('chart.select', () => 'ok')

    await expect(tools.dispatch({ tool: 'chart.select', args: {} })).resolves.toEqual({
      kind: 'error',
      code: RPC_ERROR.invalidParams,
      message: 'invalid params',
    })
    await expect(tools.dispatch({ callId: 'c1', args: {} })).resolves.toEqual({
      kind: 'error',
      code: RPC_ERROR.invalidParams,
      message: 'invalid params',
    })
    await expect(tools.dispatch(null)).resolves.toEqual({
      kind: 'error',
      code: RPC_ERROR.invalidParams,
      message: 'invalid params',
    })
  })

  it('aborts the handler signal and answers cancelled when $/cancel arrives', async () => {
    const tools = new ToolRegistry()
    let signal: AbortSignal | undefined
    let release: (() => void) | undefined
    tools.define('wait', (_args, ctx) => {
      signal = ctx.signal
      return new Promise((resolve) => {
        release = () => resolve('late')
      })
    })

    const pending = tools.dispatch({ callId: 'call-9', tool: 'wait', args: {} })
    expect(tools.cancel('call-9')).toBe(true)
    expect(signal?.aborted).toBe(true)

    await expect(pending).resolves.toEqual({
      kind: 'result',
      result: { ok: false, error: { code: 'CANCELLED', message: 'tool call cancelled' } },
    })
    release?.()
  })

  it('ignores a cancel for an unknown call id', () => {
    const tools = new ToolRegistry()

    expect(tools.cancel('missing')).toBe(false)
  })

  it('rejects invalid registrations', () => {
    const tools = new ToolRegistry()

    expect(() => tools.define('', () => 'ok')).toThrowError(ExtensionError)
    expect(() => tools.define('   ', () => 'ok')).toThrowError(ExtensionError)
    expect(() => tools.define('broken', undefined as unknown as ToolHandler)).toThrowError(ExtensionError)
    expect(tools.has('broken')).toBe(false)
  })

  it('lists defined tools and clears everything on cancelAll', () => {
    const tools = new ToolRegistry()
    tools.define('a', () => 1)
    tools.define('b', () => 2)

    expect(tools.has('a')).toBe(true)
    expect(tools.names()).toEqual(['a', 'b'])

    tools.cancelAll()
    expect(tools.names()).toEqual([])
    expect(tools.has('a')).toBe(false)
  })
})
