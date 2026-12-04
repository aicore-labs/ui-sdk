/** Typed `host/llm.*` wrappers. API keys never reach the UI. */
import { ExtensionError, RPC_ERROR } from './errors.js'
import { asRecord } from './json.js'
import type { RpcCallOptions } from './rpc.js'

export const LLM_METHODS = {
  models: 'host/llm.models',
  chat: 'host/llm.chat',
} as const

/** Chat can take much longer than the 30 s default used by ordinary host calls. */
export const LLM_CHAT_TIMEOUT_MS = 120000

export interface LLMModel {
  id: string
  name: string
  provider: string
  model: string
  contextWindow?: number
  tags: string[]
  health: string
}

export interface LLMLimits {
  maxMessages: number
  maxInputBytes: number
  maxOutputTokens: number
  timeoutMs: number
}

export interface LLMModels {
  granted: boolean
  default?: string
  models: LLMModel[]
  limits: LLMLimits
}

export interface LLMMessage {
  role: string
  content: string
}

export interface LLMUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface LLMChatRequest {
  model?: string
  messages: LLMMessage[]
  temperature?: number
  maxOutputTokens?: number
}

export interface LLMChatResult {
  model: string
  message: LLMMessage
  finishReason?: string
  usage?: LLMUsage
}

export interface LLMApi {
  /** Models the host granted to this extension. */
  models(): Promise<LLMModels>
  /** Run one non-streaming chat through the host. */
  chat(request: LLMChatRequest): Promise<LLMChatResult>
}

export interface LLMCaller {
  call(method: string, params?: unknown, options?: RpcCallOptions): Promise<unknown>
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function createLLMApi(caller: LLMCaller): LLMApi {
  return {
    async models() {
      const payload = asRecord(await caller.call(LLM_METHODS.models, {}))
      if (!payload) {
        throw new ExtensionError(RPC_ERROR.internal, 'host/llm.models did not answer an object')
      }
      const models: LLMModel[] = []
      if (Array.isArray(payload.models)) {
        for (const item of payload.models) {
          const entry = asRecord(item)
          if (!entry) continue
          models.push({
            id: text(entry.id),
            name: text(entry.name),
            provider: text(entry.provider),
            model: text(entry.model),
            ...(typeof entry.contextWindow === 'number' ? { contextWindow: entry.contextWindow } : {}),
            tags: Array.isArray(entry.tags)
              ? entry.tags.filter((tag): tag is string => typeof tag === 'string')
              : [],
            health: text(entry.health),
          })
        }
      }
      const limits = asRecord(payload.limits) ?? {}
      return {
        granted: payload.granted === true,
        ...(typeof payload.default === 'string' && payload.default !== '' ? { default: payload.default } : {}),
        models,
        limits: {
          maxMessages: num(limits.maxMessages),
          maxInputBytes: num(limits.maxInputBytes),
          maxOutputTokens: num(limits.maxOutputTokens),
          timeoutMs: num(limits.timeoutMs),
        },
      }
    },
    async chat(request) {
      const payload = asRecord(
        await caller.call(LLM_METHODS.chat, request, { timeoutMs: LLM_CHAT_TIMEOUT_MS }),
      )
      if (!payload) {
        throw new ExtensionError(RPC_ERROR.internal, 'host/llm.chat did not answer an object')
      }
      const message = asRecord(payload.message) ?? {}
      const usage = asRecord(payload.usage)
      return {
        model: text(payload.model),
        message: {
          role: text(message.role) || 'assistant',
          content: text(message.content),
        },
        ...(text(payload.finishReason) ? { finishReason: text(payload.finishReason) } : {}),
        ...(usage
          ? {
              usage: {
                promptTokens: num(usage.promptTokens),
                completionTokens: num(usage.completionTokens),
                totalTokens: num(usage.totalTokens),
              },
            }
          : {}),
      }
    },
  }
}
