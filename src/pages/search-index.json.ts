import type { APIRoute } from 'astro'
import { getCollection } from 'astro:content'

export const prerender = true

export interface SearchDoc {
  slug: string
  title: string
  description: string
  text: string
}

// Keep identifiers, globs and fenced code searchable. Only Markdown emphasis
// outside code is removed, so a snippet never exposes prose's raw `**` markers
// while `tool_result`, `src/**/*.ts` and `2 ** retries` keep their real text.
function stripInlineMarkdown(line: string): string {
  return line.split(/(`+[^`]*`+)/g).map((part, index) => {
    if (index % 2 === 1) return part
    return part
      .replace(/<[^>]+>/g, ' ')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      // Delimiters joined to an ASCII identifier, exponent or path are data,
      // not prose emphasis. CJK on either side remains a valid text boundary.
      .replace(/(?<![A-Za-z0-9*\\/])\*\*(?![\s*])([^*\n]+?\S)\*\*(?![A-Za-z0-9*\\/])/g, '$1')
      .replace(/(?<![A-Za-z0-9_\\/])__(?![\s_])([^\n]+?\S)__(?![A-Za-z0-9_\\/])/g, '$1')
      .replace(/(?<![A-Za-z0-9_*\\/])\*(?![\s*])([^*\n]+?\S)\*(?![A-Za-z0-9_*\\/])/g, '$1')
      .replace(/(?<![A-Za-z0-9_\\/])_(?![\s_])([^_\n]+?\S)_(?![A-Za-z0-9_\\/])/g, '$1')
  }).join('')
}

export function toPlainText(body: string): string {
  let fence: string | null = null
  const lines: string[] = []

  for (const line of body.split('\n')) {
    const marker = line.trimStart().match(/^(```+|~~~+)/)?.[1]
    if (marker) {
      const delimiter = marker[0].repeat(3)
      if (!fence) fence = delimiter
      else if (marker.startsWith(fence)) fence = null
      lines.push(line)
      continue
    }
    if (fence) {
      lines.push(line)
      continue
    }
    if (/^import\s.+$/.test(line)) continue
    lines.push(stripInlineMarkdown(line))
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export const GET: APIRoute = async () => {
  const entries = await getCollection('docs')
  const visible = import.meta.env.PROD ? entries.filter((e) => !e.data.draft) : entries

  const docs: SearchDoc[] = visible.map((entry) => ({
    slug: entry.id,
    title: entry.data.title,
    description: entry.data.description ?? '',
    text: toPlainText(entry.body ?? ''),
  }))

  return new Response(JSON.stringify(docs), {
    headers: { 'Content-Type': 'application/json' },
  })
}
