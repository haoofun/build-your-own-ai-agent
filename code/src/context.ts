import type { AfterToolCall } from './agent.js'

const DEFAULT_MAX_TOOL_RESULT_CHARS = 20_000

function newlineCount(value: string): number {
  return value.match(/\n/g)?.length ?? 0
}

export function truncateToolResult(
  content: string,
  maxChars = DEFAULT_MAX_TOOL_RESULT_CHARS,
): string {
  if (content.length <= maxChars) return content
  if (maxChars < 200) {
    throw new Error('maxChars must be at least 200')
  }

  // 为含精确省略计数的 marker 预留固定空间，保证返回值严格不超限。
  const markerReserve = 160
  const contentBudget = maxChars - markerReserve
  const headLength = Math.floor(contentBudget * 0.6)
  const tailLength = contentBudget - headLength
  const omitted = content.slice(
    headLength,
    content.length - tailLength,
  )
  const marker =
    `\n\n[tool output truncated: omitted ${omitted.length} characters` +
    ` and ${newlineCount(omitted)} line breaks]\n\n`

  if (marker.length > markerReserve) {
    throw new Error('truncation marker exceeded its reserved space')
  }

  return content.slice(0, headLength) +
    marker +
    content.slice(content.length - tailLength)
}

export const truncateToolCallResult: AfterToolCall = async (
  _context,
  result,
) => ({
  ...result,
  content: truncateToolResult(result.content),
})