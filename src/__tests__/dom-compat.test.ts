import { describe, expect, it } from 'vitest'
import type { MessagePortLike, ParentWindowLike, WindowLike } from '../transport.js'

/**
 * Compile-time guard: consumers must be able to pass the real DOM objects they
 * already have, without casts. A signature change that breaks assignability fails
 * `npm run typecheck`.
 */
describe('DOM structural compatibility', () => {
  it('accepts a real Window as WindowLike and ParentWindowLike', () => {
    const acceptsWindowLike = (candidate: WindowLike): unknown => candidate
    const acceptsParent = (candidate: ParentWindowLike): unknown => candidate

    expect(acceptsWindowLike(window)).toBe(window)
    expect(acceptsParent(window)).toBe(window)
    expect(acceptsParent(window.parent)).toBe(window)
  })

  it('accepts a real MessagePort as MessagePortLike', () => {
    const channel = new MessageChannel()
    const acceptsPort = (candidate: MessagePortLike): unknown => candidate

    try {
      expect(acceptsPort(channel.port1)).toBe(channel.port1)
    } finally {
      channel.port1.close()
      channel.port2.close()
    }
  })
})
