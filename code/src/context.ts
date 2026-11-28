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
  const headEnd = Math.floor(contentBudget * 0.6)
  const tailStart = content.length - (contentBudget - headEnd)
  const head = content.slice(0, headEnd).replace(/[\uD800-\uDBFF]$/u, '')
  const tail = content.slice(tailStart).replace(/^[\uDC00-\uDFFF]/u, '')
  const omitted = content.slice(head.length, content.length - tail.length)
  const marker =
    `\n\n[tool output truncated: omitted ${omitted.length} characters` +
    ` and ${newlineCount(omitted)} line breaks]\n\n`

  if (marker.length > markerReserve) {
    throw new Error('truncation marker exceeded its reserved space')
  }

  return head + marker + tail
}

export const truncateToolCallResult: AfterToolCall = async (
  _context,
  result,
) => ({
  ...result,
  content: truncateToolResult(result.content),
})
