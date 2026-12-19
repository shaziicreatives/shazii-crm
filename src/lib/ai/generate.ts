import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
  type GenerateResult,
} from './types'
import { HANDOFF_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateOpenAiCompatible } from './providers/openai-compatible'
import { generateAnthropic } from './providers/anthropic'
import { getCloudflareContext } from '@opennextjs/cloudflare'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  const { config, systemPrompt, messages } = args
  const timeoutMs = aiRequestTimeoutMs()
  const providerArgs = {
    apiKey: config.apiKey,
    model: config.model,
    systemPrompt,
    messages,
    timeoutMs,
    baseUrl: config.baseUrl,
  }

  let result: { text: string; usage: AiUsage | null }
  switch (config.provider) {
    case 'openai':
      result = await generateOpenAi(providerArgs)
      break
    case 'openai_compatible':
      result = await generateOpenAiCompatible(providerArgs)
      break
    case 'anthropic':
      result = await generateAnthropic(providerArgs)
      break
    case 'cloudflare_workers_ai': {
      try {
        const { env } = getCloudflareContext() as unknown as { env: { AI: { run: (model: string, input: unknown) => Promise<unknown> } } }
        const raw = await env.AI.run(config.model, {
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
          max_completion_tokens: 1024,
          // Gemma 4 enables reasoning by default. Disable it for concise
          // customer-support replies and a predictable text response.
          chat_template_kwargs: { enable_thinking: false },
        }) as {
          response?: string
          choices?: Array<{ message?: { content?: string | null } }>
        }

        // Older Workers AI chat models return { response: string };
        // newer OpenAI-compatible models (including Gemma 4) return
        // { choices: [{ message: { content: string } }] }.
        const generatedText =
          typeof raw?.response === 'string'
            ? raw.response
            : raw?.choices
                ?.map((choice) => choice.message?.content ?? '')
                .join('')
                .trim()

        if (!generatedText?.trim()) {
          throw new AiError(
            'Cloudflare Workers AI returned an empty response. Check the selected model and its output format.',
            { code: 'empty_response' },
          )
        }
        result = { text: generatedText, usage: null }
      } catch (err) {
        if (err instanceof AiError) throw err
        const message = err instanceof Error ? err.message : String(err)
        throw new AiError(`Cloudflare Workers AI request failed: ${message}`, { code: 'cloudflare_ai_error', status: 502 })
      }
      break
    }
    default:
      throw new AiError(`Unsupported AI provider: ${config.provider}`, {
        code: 'unsupported_provider',
        status: 400,
      })
  }

  return parseGeneration(result.text, result.usage)
}

/**
 * Split the raw model output into `{ text, handoff, usage }`. The
 * sentinel can appear alone or trailing a partial reply; either way we
 * treat the turn as a handoff and strip the marker from any remaining
 * text. `usage` is passed straight through (null when the provider
 * didn't report it).
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
): GenerateResult {
  const handoff = raw.includes(HANDOFF_SENTINEL)
  const text = raw.split(HANDOFF_SENTINEL).join('').trim()
  return { text, handoff, usage }
}
