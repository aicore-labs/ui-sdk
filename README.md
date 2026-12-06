# @aicore-labs/ui-sdk

Browser SDK for Agent Studio extension UIs. It speaks `as-ext` protocol **v1**
(`protocol/as-ext-v1.md`) and has **no runtime dependencies**.

- ESM entry: `dist/index.js` (+ `dist/index.d.ts`)
- IIFE entry: `dist/global.js`, global name `AgentStudioExtensionUI` (for static
  templates and `bundled` + `load=inline` pages)
- The package import is SSR-safe: browser globals are only touched inside `connect()`.

## Build and test

```bash
npm.cmd install
npm.cmd run typecheck   # src + tests
npm.cmd run build       # dist/index.js + dist/global.js
npm.cmd run test        # vitest, jsdom environment
```

## Quick start (ESM)

```ts
import { connect, ExtensionError } from '@aicore-labs/ui-sdk'

const client = await connect()

console.log(client.context.extension.id, client.context.window.instanceId)
console.log('theme', client.theme)

// host/* capabilities (subject to the manifest permissions)
const watchlist = (await client.storage.get('watchlist')) ?? '[]'
await client.storage.set('watchlist', JSON.stringify(['600519']))
await client.openExternal('https://example.com/docs')
await client.notify({ title: 'Refreshed', body: '5 symbols' })

// Tools the Agent may call on this UI
client.defineTool('chart.select', async (args, { callId, signal }) => {
  const { symbol } = args as { symbol: string }
  if (signal.aborted) throw new ExtensionError(-32010, 'cancelled before start')
  return { selected: symbol, callId }
})

client.onTheme((theme) => document.documentElement.classList.toggle('dark', theme === 'dark'))

window.addEventListener('pagehide', () => client.dispose())
```

`connect()` resolves only after `host/init`, so `client.context` is always populated.

## Typed usage (optional)

`connect()` stays available exactly as documented above and remains **untyped**
(`call`/`on`/`defineTool` take `string`). Types are opt-in and compile-time only: nothing
is validated at runtime (`protocol/typed-sdk.md` §10), so the wire protocol and
handshake are unchanged.

Generate the types from your `manifest.json` (requires the `aiext` CLI):

```bash
aiext types . --lang ts --out src/extension-types.ts
```

The generated file narrows `ExtensionSchema` per method/event/tool/setting and exports the
`MethodName` / `EventName` / `ToolName` / `SettingName` unions plus `SCHEMA_VERSION`. Pass it
to `createExtensionClient`:

```ts
import { createExtensionClient } from '@aicore-labs/ui-sdk'
import type { ExtensionSchema as MyExtensionSchema } from './extension-types'

const client = await createExtensionClient<MyExtensionSchema>()

// call: method name and params/result are inferred from the schema
const pong = await client.call('ping')                        // no params when the entry is `unknown`
const echo = await client.call('echo', { value: 'hello' })    // params + Promise<EchoResult>

// on: the handler payload is the generated event type
client.on('watch.changed', (event) => {
  console.log(event.symbol)
})

// defineTool: args/return type come from the tool entry
client.defineTool('hello', (args) => ({ text: args.name }))

// settings.get(): the whole settings object, not the raw { values } envelope
const settings = await client.settings.get() // ExtensionSettings
```

Without a generated schema the facade still works in its open form;
`createExtensionClient()` (or `createExtensionClient<ExtensionSchema>()`) behaves like
`connect()` with `unknown` payloads:

```ts
import { createExtensionClient } from '@aicore-labs/ui-sdk'

const client = await createExtensionClient() // same members as connect(), fully untyped
```

`TypedExtensionClient<S>` keeps every other `ExtensionClient` member unchanged (`storage`,
`window`, `notify`, `onTheme`, `dispose`, …); only `call`, `on`, `defineTool` and
`settings.get` are narrowed.

## Static templates / inline pages (IIFE)

`npm.cmd run build` also emits `dist/global.js`, an IIFE bundle exposing
`AgentStudioExtensionUI`. This is what `bundled` + `load=inline` pages should inline:

```html
<script src="./global.js"></script>
<script>
  const { connect } = AgentStudioExtensionUI
  connect().then((client) => {
    client.on('host/theme', () => {})
  })
</script>
```

### Inline CSP note

`bundled` + `load=inline` pages are mounted from `srcdoc`, so `event.origin` is
`null` and the page has no origin of its own. Requirements:

- nothing may be fetched at runtime: inline both `global.js` and every asset, and
  keep `default-src` restricted (typically `default-src 'none'; script-src
  'unsafe-inline'` as assigned by the host);
- the SDK never uses `eval`, `new Function`, inline `<style>` injection or network
  requests, so no `unsafe-eval` / `unsafe-inline` relaxation is needed beyond the
  host's own policy;
- `remote` and `served` UIs that talk to `context.service` need `connect-src`
  entries for that loopback origin (`http://127.0.0.1:<port>` / `ws://127.0.0.1:<port>`);
  bundled UIs can declare the origin in `permissions.network`, which accepts
  `http(s)://` and `ws(s)://` sources;
- the SDK writes the current theme to `<html data-theme="…" data-agent-studio-theme="…">`,
  so styling can be pure CSS without extra CSP allowances.

## Handshake (protocol §2)

`connect()` (via `performHandshake`) implements the frozen order:

1. Generate a 16-byte `crypto.getRandomValues` nonce, hex encoded.
2. Register the `message` listener **before** posting
   `{jsonrpc:"2.0",method:"ext/hello",params:{protocol:1,nonce}}` to
   `window.parent` (`targetOrigin` is `'*'`; the host validates source/origin).
3. Accept exactly one `host/init` that satisfies **all** of:
   `event.source === expectedParent`, `data.jsonrpc === '2.0'`,
   `data.method === 'host/init'`, `params.nonce === nonce`, `params.protocol === 1`.
   Frames that fail any check are ignored; a nonce match with a different
   `protocol` rejects immediately with `ExtensionError('PROTOCOL_MISMATCH')`.
4. Resolve with `{context, port}` where `port` is `event.ports?.[0]` (may be absent).
5. After the client is installed, send the `ext/ready` notification **on the port**.
   Only then may the host push `host/theme` or `ui/tool.call`.

Default handshake timeout is 30 s and rejects with
`ExtensionError('HANDSHAKE_TIMEOUT')`. If `host/init` carries no port, every later
frame goes through `window.parent.postMessage` (the contract's required fallback) and
`ext/ready` is still sent.

`connect()` rejects with `ExtensionError('NO_WINDOW')` outside a DOM and with
`ExtensionError('NO_PARENT')` when the window is not embedded.

### Injection points for tests / custom hosts

```ts
await connect({
  self,                 // WindowLike
  parent,               // ParentWindowLike (defaults to self.parent)
  handshakeTimeoutMs,   // default 30_000
  nonceFactory,         // default: 16 CSPRNG bytes as hex
  requestTimeoutMs,     // per-request default, 30_000
  targetOrigin,         // default '*'
})
```

`WindowLike`, `ParentWindowLike` and `MessagePortLike` are structural types, so a
fake window/port pair is enough to drive the SDK without a browser.

## Permissions

The host authorizes every `host/*` call against the installed manifest
(`uibridge.AuthorizeHostMethod`). Unknown **and** unauthorized methods both answer
`-32601`, so a UI cannot probe for capabilities it was not granted.

| Client member | Method | Allowed when |
| --- | --- | --- |
| `storage.get/set/delete` | `host/storage.get` / `.set` / `.delete` | `permissions.storage == "host"` |
| `openExternal` | `host/openExternal` | `permissions.openExternal == true` |
| `notify` | `host/notifications.show` | `permissions.notifications == true` |
| `window.popout` | `host/window.popout` | `ui.allowPopout != false` |
| `window.dock` | `host/window.dock` | always |
| `settings.get` | `host/settings.get` | always (secrets are never included) |
| `window.state.get/set` | `host/window.state.get` / `.set` | always |
| `llm.models` | `host/llm.models` | `permissions.llm` + a host grant |
| `llm.chat` | `host/llm.chat` | `permissions.llm` + a host grant |

Payload shapes follow `protocol/host-api.md` §4; a mismatch answers `-32602`.
`HOST_METHODS` / `HOST_METHOD_NAMES` expose the exact method set and
`src/__tests__/drift.test.ts` fails if `methods.json` gains a method the client does
not wrap.

## Client API

```ts
interface ExtensionClient {
  protocol: 1
  context: ExtensionContext      // §3 context, secrets excluded
  theme: string                  // current host theme
  call(method, params?, { timeoutMs?, signal? }): Promise<unknown>  // raw JSON-RPC request
  on(method, handler): () => void                                   // notifications (unsubscribe)
  storage: { get(key): Promise<string|null>; set(key, value): Promise<void>; delete(key): Promise<void> }
  settings: { get(key?): Promise<Record<string, unknown>> }
  openExternal(url): Promise<void>
  notify({ title, body? }): Promise<void>
  window: {
    popout(): Promise<'window'|'embedded'>
    dock(): Promise<'embedded'>
    state: { get(): Promise<unknown>; set(state): Promise<void> }
  }
  defineTool(name, handler): void
  onTheme(handler): () => void
  dispose(): void
}
```

### Requests, timeouts and cancellation

- `call()` sends `{jsonrpc:"2.0",id,method,params}` on the port and resolves with
  `result`; JSON-RPC errors reject with an `ExtensionError` carrying the wire `code`,
  `message` and `data`.
- A request without an answer rejects with `-32001` (`timeout`) after `timeoutMs`
  (default 30 s).
- Aborting `options.signal` sends the `$/cancel` notification
  (`params.id` = the JSON-RPC id of the request) and rejects with `-32002`.
  A host-sent `$/cancel` for an outstanding request does the same.
- `dispose()` rejects every pending call with `ExtensionError(-32002, 'client disposed')`,
  detaches the port listener and closes the port.

### Tools (`ui/tool.call`, protocol §5)

```ts
client.defineTool('chart.select', (args, { callId, signal }) => ({ ok: true }))
```

- The lookup key is `params.method`, falling back to `params.tool`; an unknown tool
  answers `-32601`, invalid params answer `-32602`.
- Success answers `{result: value}`; a handler throw answers the **normal result**
  `{ok:false,error:{code,message}}` because business failures travel as results.
  Thrown `ExtensionError`s keep their code/data unless the code is in the reserved
  `-32001…-32005` range, which collapses to `TOOL_ERROR`.
- `$/cancel` with the `callId` aborts `ctx.signal` and answers
  `{ok:false,error:{code:'CANCELLED'}}`; the host drops the result if it no longer
  cares. Unknown ids are a no-op.

### Theming

`host/theme` notifications update `client.theme`, the
`<html data-theme="…" data-agent-studio-theme="…">` attributes and every `onTheme`
handler, without a reload. Payloads without a non-empty `theme` string are ignored.

The optional `tokens` map carries host theme tokens (CSS custom properties). The SDK
filters entries to `--*` names with non-empty string values and writes them to
`document.documentElement.style`, so plain CSS can consume them:

```css
body {
  background: var(--color-background-primary, #121314);
  color: var(--color-text-primary, #bfbfbf);
}
```

Always keep a fallback in the `var()` call: tokens are additive and older hosts do not
send them.

#### Available tokens

The host sends the complete map on every theme change. The token names and their
semantics are part of the host contract (`protocol/as-ext-v1.md` §2.1); the values
below are the current host defaults and may change between host releases, so use them
as `var()` fallbacks rather than as a stable palette.

| Token | Purpose | Dark | Light |
| --- | --- | --- | --- |
| `--color-background-primary` | canvas / page background | `#121314` | `#ffffff` |
| `--color-background-secondary` | panel / card background | `#202122` | `#fafafd` |
| `--color-background-elevated` | popover, overlay background | `#202122` | `#fafafd` |
| `--color-background-hover` | hover wash for interactive rows | `#ffffff14` | `#00000014` |
| `--color-text-primary` | primary text | `#bfbfbf` | `#202020` |
| `--color-text-secondary` | muted text | `#8c8c8c` | `#606060` |
| `--color-text-subtle` | weakest text (hints, metadata) | `#858889` | `#606060` |
| `--color-border-primary` | default border | `#2a2b2c` | `#f0f1f2` |
| `--color-border-strong` | hover / focus border | `#333536` | `#d8d8d8` |
| `--color-accent-primary` | accent and primary action | `#297aa0` | `#0069cc` |
| `--color-accent-contrast` | text on the accent color | `#ffffff` | `#ffffff` |
| `--color-status-success` | success state | `#3fb950` | `#1a7f37` |
| `--color-status-warning` | warning state | `#d29922` | `#9a6700` |
| `--color-status-danger` | error state | `#f85149` | `#cf222e` |

Typography and shape tokens are theme-independent:

| Token | Purpose | Value |
| --- | --- | --- |
| `--font-sans` | UI font stack | `system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif` |
| `--font-mono` | monospace font stack | `"Cascadia Code", Consolas, "Courier New", monospace` |
| `--border-radius-md` | control radius | `8px` |
| `--border-radius-lg` | panel radius | `12px` |

CSS can also branch on `<html data-theme="dark|light">` (for example to swap images or
shadows that have no token). Token values persist until a `host/theme` payload carries
a new `tokens` map, which replaces the previous map as a whole.

## Errors

`ExtensionError` exposes `code: number | string`, `message` and optional `data`, and
serialises to `{code, message, data?}` via `toJSON()`. Protocol-level codes are in
`RPC_ERROR` (`-32601`, `-32602`, `-32001`, `-32002`, …); SDK-local failures use string
codes: `HANDSHAKE_TIMEOUT`, `PROTOCOL_MISMATCH`, `INVALID_NONCE`, `NONCE_UNAVAILABLE`,
`HANDSHAKE_FAILED`, `NO_WINDOW`, `NO_PARENT`, `INVALID_TOOL`.

## Protocol references

- `protocol/as-ext-v1.md` — handshake, context, `host/*`, `ui/tool.call`
- `protocol/typed-sdk.md` — code generation and typed facades
- `protocol/methods.json` — method names, error codes, limits
- `protocol/host-api.md` — `host/*` payloads
- `protocol/conformance/README.md` — shared vectors
