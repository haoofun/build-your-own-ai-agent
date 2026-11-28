import type {
  ModelUsage,
  SystemPrompt,
} from '../src/model.js'

export function modelUsage(
  input_tokens = 0,
  output_tokens = 0,
): ModelUsage {
  return {
    input_tokens,
    output_tokens,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_creation: {
      ephemeral_5m_input_tokens: 0,
      ephemeral_1h_input_tokens: 0,
    },
  }
}

export function testSystem(
  text = 'test',
): SystemPrompt {
  return [{ type: 'text', text }]
}
