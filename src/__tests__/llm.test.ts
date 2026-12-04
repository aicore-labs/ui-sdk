import { describe, expect, it } from 'vitest'

import { ExtensionError, RPC_ERROR } from '../errors.js'
import { LLM_CHAT_TIMEOUT_MS, LLM_METHODS, createLLMApi } from '../llm.js'
import type { LLMCaller } from '../llm.js'

function caller(answer: (method: string, params: unknown, options?: unknown) => unknown): {
  caller: LLMCaller
  calls: { method: string; params: unknown; options?: unknown }[]
} {
  const calls: { method: string; params: unknown; options?: unknown }[] = []
  return {
    calls,
    caller: {
      async call(method, params, options) {
        calls.push({ method, params, options })
        return answer(method, params, options)
      },
    },
  }
}

describe('createLLMApi', () => {
  it('parses granted models and limits', async () => {
    const { caller: client } = caller(() => ({
      granted: true,
      default: 'mdl-a',
      models: [
        {
          id: 'mdl-a',
          name: 'A',
          provider: 'deepseek',
          model: 'deepseek-chat',
          tags: ['chat'],
          health: 'ready',
        },
      ],
      limits: { maxMessages: 64, maxInputBytes: 1024, maxOutputTokens: 4096, timeoutMs: 120000 },
    }))
    const api = createLLMApi(client)
    const result = await api.models()
    expect(result.granted).toBe(true)
    expect(result.default).toBe('mdl-a')
    expect(result.models[0]?.model).toBe('deepseek-chat')
    expect(result.limits.maxOutputTokens).toBe(4096)
  })

  it('uses the long chat timeout and parses usage', async () => {
    const { caller: client, calls } = caller(() => ({
      model: 'mdl-a',
      message: { role: 'assistant', content: 'ok' },
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    }))
    const api = createLLMApi(client)
    const result = await api.chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect(result.message.content).toBe('ok')
    expect(result.usage?.totalTokens).toBe(3)
    expect(calls[0]?.method).toBe(LLM_METHODS.chat)
    expect(calls[0]?.options).toEqual({ timeoutMs: LLM_CHAT_TIMEOUT_MS })
  })

  it('throws when the host returns a non-object', async () => {
    const { caller: client } = caller(() => null)
    const api = createLLMApi(client)
    const failure = await api.models().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ExtensionError)
    expect(failure).toMatchObject({ code: RPC_ERROR.internal })
  })
})
