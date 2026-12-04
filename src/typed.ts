import { connect } from './client.js'
import type { ConnectOptions, ExtensionClient } from './client.js'
import type { RpcCallOptions } from './rpc.js'
import type { EventName, ExtensionSchema, MethodName, SchemaOf, SchemaShape, SettingsOf, ToolName } from './schema.js'
import type { ToolCallContext, ToolHandler } from './tools.js'

/** Entries whose params are `unknown`/`undefined` may be called without params. */
type NoParamsMethodName<N extends ExtensionSchema> = {
  [K in MethodName<N>]: unknown extends N['methods'][K]['params']
    ? K
    : undefined extends N['methods'][K]['params']
      ? K
      : never
}[MethodName<N>]

type TypedSchemaClient<N extends ExtensionSchema> = Omit<
  ExtensionClient,
  'call' | 'on' | 'defineTool' | 'settings'
> & {
  call<K extends NoParamsMethodName<N>>(
    method: K,
    params?: undefined,
    options?: RpcCallOptions,
  ): Promise<N['methods'][K]['result']>
  call<K extends MethodName<N>>(
    method: K,
    params: N['methods'][K]['params'],
    options?: RpcCallOptions,
  ): Promise<N['methods'][K]['result']>
  on<K extends EventName<N>>(method: K, handler: (params: N['events'][K]) => void): () => void
  defineTool<K extends ToolName<N>>(
    name: K,
    handler: (args: N['tools'][K]['args'], ctx: ToolCallContext) => N['tools'][K]['result'] | Promise<N['tools'][K]['result']>,
  ): void
  /** `host/settings.get` without the `{ values }` envelope. */
  settings: { get(): Promise<N['settings']> }
}

/**
 * `ExtensionClient` with `call`/`on`/`defineTool`/`settings.get` narrowed by a schema from
 * `agentstudio-ext types --lang ts` (typed-sdk.md §9.1). Everything else is unchanged.
 */
export type TypedExtensionClient<S extends SchemaShape = ExtensionSchema> = TypedSchemaClient<SchemaOf<S>>

/** Types of the typed `call`/`on`/`defineTool` slots, used to bridge the casts below. */
type TypedMembers<S extends SchemaShape> = {
  call: TypedExtensionClient<S>['call']
  on: TypedExtensionClient<S>['on']
  defineTool: TypedExtensionClient<S>['defineTool']
}

/**
 * `connect()` plus the compile-time types of `S`. Generics are compile-time only: nothing is
 * validated at runtime (typed-sdk.md §10) and every member delegates to the untyped client.
 * The casts only bridge the generic signatures; the wire protocol is untouched.
 */
export async function createExtensionClient<S extends SchemaShape = ExtensionSchema>(
  options: ConnectOptions = {},
): Promise<TypedExtensionClient<S>> {
  const base = await connect(options)
  const members: TypedMembers<S> = {
    call: ((method: string, params?: unknown, callOptions?: RpcCallOptions) =>
      base.call(method, params, callOptions)) as TypedMembers<S>['call'],
    on: ((method: string, handler: (params: unknown) => void) => base.on(method, handler)) as TypedMembers<S>['on'],
    defineTool: ((name: string, handler: ToolHandler) => base.defineTool(name, handler)) as TypedMembers<S>['defineTool'],
  }
  const settings: TypedExtensionClient<S>['settings'] = {
    async get() {
      return (await base.settings.get()) as SettingsOf<S>
    },
  }

  return {
    protocol: base.protocol,
    context: base.context,
    storage: base.storage,
    llm: base.llm,
    window: base.window,
    settings,
    get theme() {
      return base.theme
    },
    call: members.call,
    on: members.on,
    openExternal: (url) => base.openExternal(url),
    notify: (input) => base.notify(input),
    defineTool: members.defineTool,
    onTheme: (handler) => base.onTheme(handler),
    dispose: () => base.dispose(),
  }
}
