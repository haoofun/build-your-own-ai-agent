import Anthropic from '@anthropic-ai/sdk'
import { createAnthropicCountInputTokens } from '../src/model.js'
import { createSessionState } from '../src/session.js'
import { createSessionDraft, planningTools, todoContextMessage } from '../src/planning.js'
import { createExplorerTool } from '../src/task.js'
import { tools } from '../src/tools.js'
import type { EvalConfig } from './types.js'

export function createRuntime(config: EvalConfig) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
  const countInputTokens = createAnthropicCountInputTokens({ client, model: config.model })
  return {
    dependencies: {
      client, countInputTokens,
      async createTools(options: { features: EvalConfig['features']; callModel: Parameters<typeof createExplorerTool>[0] }) {
        const draft = createSessionDraft(createSessionState())
        return {
          tools: [
            ...tools,
            ...(options.features.todo ? planningTools(draft, async () => false).filter((t) => t.definition.name === 'todo_write') : []),
            createExplorerTool(options.callModel, countInputTokens),
          ],
          readPinned: async () => options.features.todo ? [todoContextMessage(draft.todos)] : [],
          async close() {},
        }
      },
    },
    async close() {},
  }
}
