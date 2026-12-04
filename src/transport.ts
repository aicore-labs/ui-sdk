/**
 * Structural transport types. They match `MessagePort`, `MessageEvent` and `Window`
 * closely enough that the SDK never needs a DOM cast at runtime, while still letting
 * tests drive a fake window/port pair.
 */

export interface MessageEventLike {
  readonly data: unknown
  readonly source?: unknown
  readonly origin?: string
  readonly ports?: readonly unknown[]
}

export type MessageListener = (event: MessageEventLike) => void

/** Subset of `MessagePort` used by the UI link. */
export interface MessagePortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void
  addEventListener(type: 'message', listener: MessageListener): void
  removeEventListener?(type: 'message', listener: MessageListener): void
  start?(): void
  close?(): void
}

/** The window that embeds the UI (an iframe `contentWindow`). */
export interface ParentWindowLike {
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void
}

/** The window the UI runs in. */
export interface WindowLike extends ParentWindowLike {
  readonly parent: ParentWindowLike | null
  addEventListener(type: 'message', listener: MessageListener): void
  removeEventListener(type: 'message', listener: MessageListener): void
}

export interface ParentPortOptions {
  targetOrigin?: string
}

/**
 * Fallback transport for a `host/init` without a transferred `MessagePort`
 * (contract §2: the UI must keep working over `window.parent.postMessage`).
 */
export function createParentPort(
  self: WindowLike,
  parent: ParentWindowLike,
  options: ParentPortOptions = {},
): MessagePortLike {
  const targetOrigin = options.targetOrigin ?? '*'
  const listeners = new Set<MessageListener>()

  const onWindowMessage: MessageListener = (event) => {
    if (event.source !== undefined && event.source !== parent) return
    for (const listener of [...listeners]) listener(event)
  }

  return {
    postMessage(message, transfer) {
      if (transfer === undefined) parent.postMessage(message, targetOrigin)
      else parent.postMessage(message, targetOrigin, transfer)
    },
    addEventListener(_type, listener) {
      if (listeners.size === 0) self.addEventListener('message', onWindowMessage)
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
      if (listeners.size === 0) self.removeEventListener('message', onWindowMessage)
    },
    start() {
      // window.postMessage needs no explicit activation, unlike MessagePort.
    },
    close() {
      if (listeners.size > 0) self.removeEventListener('message', onWindowMessage)
      listeners.clear()
    },
  }
}
