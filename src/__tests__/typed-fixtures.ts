/**
 * Shapes mirroring `agentstudio-ext types . --lang ts` output (typed-sdk.md §5):
 * interfaces (no index signature) narrowed per manifest entry.
 */
export interface EchoParams {
  value: string
}

export interface EchoResult {
  value: string
}

export interface PingResult {
  pong: true
}

export interface WatchChangedEvent {
  symbol: string
  price: number
}

export interface HelloArgs {
  name: string
}

export interface HelloOutput {
  text: string
}

export interface DemoMethods {
  echo: { params: EchoParams; result: EchoResult }
  /** A method without a params schema; callers may omit params. */
  ping: { params: unknown; result: PingResult }
  /** A hand-written entry with `undefined` params; callers may omit params too. */
  noop: { params: undefined; result: { ok: true } }
}

export interface DemoEvents {
  'watch.changed': WatchChangedEvent
}

export interface DemoTools {
  hello: { args: HelloArgs; result: HelloOutput }
}

export interface DemoSettings {
  GREETING: string
}

export interface DemoExtensionSchema {
  methods: DemoMethods
  events: DemoEvents
  tools: DemoTools
  settings: DemoSettings
}
