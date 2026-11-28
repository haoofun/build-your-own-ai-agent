import type { CallModel, CountInputTokens } from './model.js'
import type { SessionDraft } from './session.js'
import type { Tool } from './tools.js'
import { tools } from './tools.js'
import { planningTools } from './planning.js'
import { createExplorerTool } from './task.js'

// Recreate the explorer for each parent run: its launch budget is per-run.
// Only the explicit remote list reaches the parent; explorer owns Read/Grep.
export function createParentTools(options: {
  draft: SessionDraft
  confirmPlan(plan: string, signal: AbortSignal): Promise<boolean>
  callModel: CallModel
  countInputTokens: CountInputTokens
  remote?: readonly Tool[]
}): { local: Tool[]; all: Tool[] } {
  const local = [
    ...tools,
    ...planningTools(options.draft, options.confirmPlan),
    createExplorerTool(options.callModel, options.countInputTokens),
  ]
  const all = [...local, ...(options.remote ?? [])].sort((a, b) =>
    a.definition.name < b.definition.name ? -1 : a.definition.name > b.definition.name ? 1 : 0,
  )
  if (new Set(all.map((tool) => tool.definition.name)).size !== all.length) {
    throw new Error('Duplicate tool definition name')
  }
  return { local, all }
}
