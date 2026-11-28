import Anthropic from '@anthropic-ai/sdk'

export const MODEL = 'claude-haiku-4-5'
const client = new Anthropic({ maxRetries: 0 })

export type ModelUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  cache_creation: {
    ephemeral_5m_input_tokens: number
    ephemeral_1h_input_tokens: number
  }
}

export type ModelResponse = {
  content: Anthropic.ContentBlockParam[]
  stop_reason: Anthropic.StopReason | null
  usage: ModelUsage
}

export type ModelRetry = {
  attempt: number
  delayMs: number
  error: string
}

export type SystemPrompt = Anthropic.TextBlockParam[]

export type ModelRequest = {
  messages: Anthropic.MessageParam[]
  tools: Anthropic.Tool[]
  system: SystemPrompt
  signal: AbortSignal
  maxTokens?: number
  onTextDelta(delta: string): void
  onRetry?(retry: ModelRetry): void
}

export type TokenCountRequest = {
  messages: Anthropic.MessageParam[]
  tools: Anthropic.Tool[]
  system: SystemPrompt
  signal: AbortSignal
}

export type CallModel = (
  request: ModelRequest,
) => Promise<ModelResponse>

export type CountInputTokens = (
  request: TokenCountRequest,
) => Promise<number>

function readUsage(usage: Anthropic.Usage): ModelUsage {
  return {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_read_input_tokens:
      usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens:
      usage.cache_creation_input_tokens ?? 0,
    cache_creation: {
      ephemeral_5m_input_tokens:
        usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
      ephemeral_1h_input_tokens:
        usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    },
  }
}

export function buildMessageParams(
  request: ModelRequest,
): Anthropic.MessageStreamParams {
  return {
    model: MODEL,
    // Coding tasks often need room for a large tool call, especially when
    // write_file carries the whole file in JSON.
    max_tokens: request.maxTokens ?? 8192,
    system: request.system,
    messages: request.messages,
    tools: request.tools,
    cache_control: {
      type: 'ephemeral',
      ttl: '5m',
    },
    ...(request.tools.length === 0 ? {} : {
      tool_choice: {
        type: 'auto' as const,
        disable_parallel_tool_use: false,
      },
    }),
  }
}

export const callModelAnthropic: CallModel = async (
  request,
) => {
  const stream = client.messages.stream(
    buildMessageParams(request),
    { signal: request.signal },
  )

  stream.on('text', request.onTextDelta)
  const message = await stream.finalMessage()

  return {
    content: message.content,
    stop_reason: message.stop_reason,
    usage: readUsage(message.usage),
  }
}

export const countInputTokensAnthropic: CountInputTokens =
  async (request) => {
    const result = await client.messages.countTokens(
      {
        model: MODEL,
        system: request.system,
        messages: request.messages,
        tools: request.tools,
      },
      { signal: request.signal },
    )

    return result.input_tokens
  }
