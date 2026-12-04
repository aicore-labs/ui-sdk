import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionError } from '../errors.js'
import { performHandshake, randomNonce } from '../handshake.js'
import type { HandshakeOptions } from '../handshake.js'
import type { ParentWindowLike } from '../transport.js'
import { DEFAULT_CONTEXT, FakePort, FakeWindow } from './harness.js'

const NONCE = 'ab'.repeat(16)

interface Target {
  self: FakeWindow
  parent: ParentWindowLike
  sent: { message: unknown; targetOrigin: string }[]
  promise: Promise<unknown>
}

function createTarget(overrides: Partial<HandshakeOptions> = {}): Target {
  const self = new FakeWindow()
  const sent: { message: unknown; targetOrigin: string }[] = []
  const parent: ParentWindowLike = {
    postMessage: (message, targetOrigin) => {
      sent.push({ message, targetOrigin })
    },
  }
  self.parent = parent
  const promise = performHandshake({ self, parent, timeoutMs: 100, nonceFactory: () => NONCE, ...overrides })
  return { self, parent, sent, promise }
}

function initFrame(nonce = NONCE, protocol = 1, context: unknown = DEFAULT_CONTEXT): Record<string, unknown> {
  return { jsonrpc: '2.0', method: 'host/init', params: { protocol, nonce, context } }
}

async function settled(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  )
}

describe('performHandshake', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends ext/hello first and resolves context plus transferred port on a matching nonce', async () => {
    const target = createTarget()
    expect(target.sent).toEqual([
      { message: { jsonrpc: '2.0', method: 'ext/hello', params: { protocol: 1, nonce: NONCE } }, targetOrigin: '*' },
    ])

    const [uiPort] = FakePort.pair()
    target.self.dispatch({ data: initFrame(), source: target.parent, ports: [uiPort] })

    await expect(target.promise).resolves.toEqual({ nonce: NONCE, context: DEFAULT_CONTEXT, port: uiPort })
    expect(target.self.listenerCount).toBe(0)
  })

  it('retries ext/hello until the host answers and then stops', async () => {
    vi.useFakeTimers()
    const target = createTarget({ retryIntervalMs: 10, timeoutMs: 1000 })
    expect(target.sent).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(35)
    expect(target.sent.length).toBeGreaterThan(1)

    target.self.dispatch({ data: initFrame(), source: target.parent })
    await expect(target.promise).resolves.toMatchObject({ nonce: NONCE })

    const sentAfterSettle = target.sent.length
    await vi.advanceTimersByTimeAsync(50)
    expect(target.sent).toHaveLength(sentAfterSettle)
  })

  it('resolves without a port when the host transfers none', async () => {
    const target = createTarget()
    target.self.dispatch({ data: initFrame(), source: target.parent })

    const result = (await target.promise) as { port?: unknown }
    expect(result.port).toBeUndefined()
  })

  it('ignores host/init with a different nonce and times out', async () => {
    const target = createTarget({ timeoutMs: 60 })
    target.self.dispatch({ data: initFrame('deadbeef'), source: target.parent })

    const failure = await settled(target.promise)
    expect(failure).toBeInstanceOf(ExtensionError)
    expect((failure as ExtensionError).code).toBe('HANDSHAKE_TIMEOUT')
    expect(target.self.listenerCount).toBe(0)
  })

  it('ignores host/init from a window that is not the expected parent', async () => {
    const target = createTarget({ timeoutMs: 60 })
    const imposter: ParentWindowLike = { postMessage: () => {} }
    target.self.dispatch({ data: initFrame(), source: imposter })

    const failure = await settled(target.promise)
    expect((failure as ExtensionError).code).toBe('HANDSHAKE_TIMEOUT')
  })

  it('rejects immediately when the host answers another protocol', async () => {
    const target = createTarget({ timeoutMs: 5000 })
    const startedAt = Date.now()
    target.self.dispatch({ data: initFrame(NONCE, 2), source: target.parent })

    const failure = await settled(target.promise)
    expect(failure).toBeInstanceOf(ExtensionError)
    expect((failure as ExtensionError).code).toBe('PROTOCOL_MISMATCH')
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })

  it('skips unrelated, malformed and context-less frames but still resolves the real host/init', async () => {
    const target = createTarget()
    target.self.dispatch({ data: 'not-a-frame', source: target.parent })
    target.self.dispatch({ data: { jsonrpc: '1.0', method: 'host/init', params: { nonce: NONCE } }, source: target.parent })
    target.self.dispatch({ data: { jsonrpc: '2.0', method: 'host/theme', params: { theme: 'light' } }, source: target.parent })
    target.self.dispatch({ data: initFrame(NONCE, 1, undefined), source: target.parent })
    target.self.dispatch({ data: initFrame(), source: target.parent })

    await expect(target.promise).resolves.toMatchObject({ nonce: NONCE })
  })

  it('rejects with the error raised by an injected nonceFactory', async () => {
    const target = createTarget({
      nonceFactory: () => {
        throw new ExtensionError('NONCE_UNAVAILABLE', 'no crypto here')
      },
    })

    await expect(target.promise).rejects.toMatchObject({ code: 'NONCE_UNAVAILABLE' })
    expect(target.sent).toHaveLength(0)
  })

  it('rejects an empty nonce as invalid', async () => {
    const target = createTarget({ nonceFactory: () => '' })

    await expect(target.promise).rejects.toMatchObject({ code: 'INVALID_NONCE' })
  })

  it('rejects when the parent cannot receive the hello frame', async () => {
    const self = new FakeWindow()
    const parent: ParentWindowLike = {
      postMessage: () => {
        throw new Error('detached frame')
      },
    }

    const failure = await settled(performHandshake({ self, parent, timeoutMs: 100, nonceFactory: () => NONCE }))
    expect(failure).toBeInstanceOf(ExtensionError)
    expect(failure).toMatchObject({ code: 'HANDSHAKE_FAILED', message: 'detached frame' })
  })
})

describe('randomNonce', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('produces 32 hex characters that differ between page loads', () => {
    const first = randomNonce()
    const second = randomNonce()

    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(second).not.toBe(first)
  })

  it('throws when crypto.getRandomValues is unavailable', () => {
    vi.stubGlobal('crypto', undefined)

    let caught: unknown
    try {
      randomNonce()
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ExtensionError)
    expect((caught as ExtensionError).code).toBe('NONCE_UNAVAILABLE')
  })
})
