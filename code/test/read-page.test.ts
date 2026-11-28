import assert from 'node:assert/strict'
import test from 'node:test'
import { truncateToolResult } from '../src/context.js'
import {
  formatReadPage,
  READ_MAX_CHARS,
  readPositiveInteger,
} from '../src/read-page.js'

test('pages through the middle without triggering the global truncator', () => {
  const content = Array.from(
    { length: 5_000 },
    (_, index) => `value_${index + 1}_${'x'.repeat(40)}`,
  ).join('\n')
  let offset = 1
  const restored: string[] = []

  while (offset <= 5_000) {
    const page = formatReadPage(content, offset)
    assert.ok(page.length <= READ_MAX_CHARS)
    assert.equal(truncateToolResult(page), page)

    const rows = page.split('\n').slice(0, -1)
    assert.ok(rows.length > 0)
    restored.push(
      ...rows.map((row) =>
        row.slice(row.indexOf('\t') + 1),
      ),
    )
    offset += rows.length

    if (offset <= 5_000) {
      assert.ok(page.includes(`offset=${offset}`))
    }
  }

  assert.equal(restored.join('\n'), content)
  assert.match(
    formatReadPage(content, 2_500, 1),
    /^2500\tvalue_2500_/,
  )
})

test('defines empty, EOF, CRLF and long-line behavior', () => {
  assert.match(formatReadPage(''), /0 lines/)
  assert.match(formatReadPage('a\n', 2), /EOF/)
  assert.match(
    formatReadPage('a\r\nb\r\n', 2, 1),
    /^2\tb\r\n/,
  )
  assert.match(formatReadPage('\n'), /^1\t\n/)
  assert.match(
    formatReadPage('x'.repeat(10_000)),
    /line truncated/,
  )

  const unicode = formatReadPage(
    'x'.repeat(1_999) + '😀',
  )
  assert.ok(!unicode.includes('\ud83d'))

  for (const value of [
    0,
    -1,
    1.5,
    '2',
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.throws(() =>
      readPositiveInteger(value, 1, 'offset'),
    )
  }
})
