/**
 * Compile-time assertions for the typed facade. The bodies only run under `tsc`
 * (`tsconfig.test.json`); the single `it()` keeps the file a valid, no-op runtime test.
 */
import { describe, expect, it, expectTypeOf } from 'vitest'
import { connect } from '../client.js'
import type { ExtensionClient } from '../client.js'
import type { ExtensionSchema, MethodName } from '../schema.js'
import type { TypedExtensionClient } from '../typed.js'
import type {
  DemoExtensionSchema,
  DemoSettings,
  EchoResult,
  HelloArgs,
  PingResult,
  WatchChangedEvent,
} from './typed-fixtures.js'

type Demo = TypedExtensionClient<DemoExtensionSchema>

function assertMethodCalls(client: Demo): void {
  expectTypeOf<MethodName<DemoExtensionSchema>>().toEqualTypeOf<'echo' | 'ping' | 'noop'>()
  expectTypeOf(client.call('echo', { value: 'x' })).toEqualTypeOf<Promise<EchoResult>>()
  expectTypeOf(client.call('ping')).toEqualTypeOf<Promise<PingResult>>()
  expectTypeOf(client.call('ping', undefined)).toEqualTypeOf<Promise<PingResult>>()
  expectTypeOf(client.call('noop')).toEqualTypeOf<Promise<{ ok: true }>>()

  // @ts-expect-error unknown method names are rejected
  void client.call('methods.unknown')
  // @ts-expect-error params must match EchoParams
  void client.call('echo', { value: 42 })
  // @ts-expect-error params are required when the entry declares them
  void client.call('echo')
}

async function assertResults(client: Demo): Promise<void> {
  const result = await client.call('echo', { value: 'x' })
  expectTypeOf(result).toEqualTypeOf<EchoResult>()
  // @ts-expect-error EchoResult is not a string
  const wrong: string = result
  void wrong
}

function assertEvents(client: Demo): void {
  client.on('watch.changed', (params) => {
    expectTypeOf(params).toEqualTypeOf<WatchChangedEvent>()
    expectTypeOf(params.symbol).toBeString()
  })
  // @ts-expect-error unknown event names are rejected
  void client.on('watch.unknown', () => {})
}

function assertTools(client: Demo): void {
  client.defineTool('hello', (args, ctx) => {
    expectTypeOf(args).toEqualTypeOf<HelloArgs>()
    expectTypeOf(ctx.callId).toBeString()
    return { text: args.name }
  })
  // @ts-expect-error tool args must match HelloArgs
  void client.defineTool('hello', (args: { nope: number }) => ({ text: String(args.nope) }))
  // @ts-expect-error unknown tool names are rejected
  void client.defineTool('missing', () => ({}))
}

async function assertSettings(client: Demo): Promise<void> {
  const settings = await client.settings.get()
  expectTypeOf(settings).toEqualTypeOf<DemoSettings>()
  expectTypeOf(settings.GREETING).toBeString()
  // @ts-expect-error settings only declares known keys
  void settings.UNKNOWN
}

function assertOpenSchema(client: TypedExtensionClient): void {
  expectTypeOf<MethodName<ExtensionSchema>>().toEqualTypeOf<string>()
  expectTypeOf(client.call('any.method')).toEqualTypeOf<Promise<unknown>>()
  expectTypeOf(client.call('any.method', { anything: true })).toEqualTypeOf<Promise<unknown>>()
  expectTypeOf(client.settings.get()).toEqualTypeOf<Promise<Record<string, unknown>>>()
}

interface EmptySchema {
  methods: {}
  events: {}
  tools: {}
  settings: {}
}

function assertEmptySchema(client: TypedExtensionClient<EmptySchema>): void {
  // @ts-expect-error an empty schema exposes no methods
  void client.call('anything')
}

function assertForwardedMembers(client: Demo): void {
  expectTypeOf(client.storage.get('key')).toEqualTypeOf<Promise<string | null>>()
  expectTypeOf(client.context.extension.id).toBeString()
  expectTypeOf(client.onTheme).toBeFunction()
}

describe('typed facade type surface', () => {
  it('compiles the type-level assertions and keeps connect() untyped', () => {
    expectTypeOf(connect).returns.toEqualTypeOf<Promise<ExtensionClient>>()
    const assertions = [
      assertMethodCalls,
      assertResults,
      assertEvents,
      assertTools,
      assertSettings,
      assertOpenSchema,
      assertEmptySchema,
      assertForwardedMembers,
    ]
    expect(assertions.every((assertion) => typeof assertion === 'function')).toBe(true)
  })
})
