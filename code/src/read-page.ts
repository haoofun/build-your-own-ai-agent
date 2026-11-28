export const READ_MAX_LINES = 2_000
export const READ_MAX_CHARS = 18_000
const MAX_LINE_CHARS = 2_000
const FOOTER_RESERVE = 600

export function readPositiveInteger(
  value: unknown,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback

  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    throw new Error(`${name} must be a positive safe integer`)
  }

  return value
}

export function formatReadPage(
  content: string,
  offset = 1,
  limit = READ_MAX_LINES,
): string {
  readPositiveInteger(offset, 1, 'offset')
  readPositiveInteger(limit, READ_MAX_LINES, 'limit')

  // Split on LF but keep CR so text copied from a CRLF file still matches
  // the original content passed to edit_file.
  const lines = content === '' ? [] : content.split('\n')
  if (content.endsWith('\n')) lines.pop()

  const total = lines.length
  if (total === 0) return '[empty file: 0 lines]'
  if (offset > total) {
    return `[EOF: file has ${total} lines; offset=${offset}]`
  }

  const output: string[] = []
  let chars = 0
  let index = offset - 1
  const end = Math.min(
    total,
    index + Math.min(limit, READ_MAX_LINES),
  )

  for (; index < end; index += 1) {
    const line = lines[index]!
    let visible = line

    if (line.length > MAX_LINE_CHARS) {
      let cut = MAX_LINE_CHARS
      // Avoid slicing between the two UTF-16 code units of a surrogate pair.
      const last = line.charCodeAt(cut - 1)
      if (last >= 0xd800 && last <= 0xdbff) cut -= 1
      visible = line.slice(0, cut) +
        ` [line truncated: ${line.length - cut} UTF-16 units omitted]`
    }

    const numbered = `${index + 1}\t${visible}`
    if (
      chars + numbered.length + 1 >
      READ_MAX_CHARS - FOOTER_RESERVE
    ) {
      break
    }

    output.push(numbered)
    chars += numbered.length + 1
  }

  const footer =
    `[file: ${total} lines; returned ${offset}-${index}. ` +
    (index < total
      ? `Continue with offset=${index + 1}.`
      : 'End of file.') +
    ' Line numbers and truncation notices are not file content.]'

  return output.join('\n') + '\n' + footer
}
