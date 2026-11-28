import { readFileSync } from 'node:fs'
import { defineConfig } from 'astro/config'
import react from '@astrojs/react'
import mdx from '@astrojs/mdx'
import {
  transformerNotationDiff,
  transformerNotationHighlight,
  transformerNotationFocus,
} from '@shikijs/transformers'
import {
  transformerFileTitle,
  transformerTerminalPrompt,
} from './src/data/shiki-transformers'

// Reuse the Pages redirect table for local development and static previews.
const redirects = Object.fromEntries(
  readFileSync(new URL('./public/_redirects', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [from, destination] = line.split(/\s+/)
      return [from, { destination, status: 301 as const }]
    }),
)

export default defineConfig({
  site: 'https://build-your-own-ai-agent.com',
  redirects,
  markdown: {
    // 双主题：token 颜色由 Shiki 出（明 light-plus / 暗 dark-plus，即 VS Code
    // 默认的 Light+/Dark+）——读者在编辑器里看到的就是这套配色，关键字、字符串、
    // 函数名、类型分属不同色相，比 github-* 的低饱和更容易逐行扫读。
    // 代码面背景仍用设计 token（bg-soft），不用主题自带的底色。
    shikiConfig: {
      themes: { light: 'light-plus', dark: 'dark-plus' },
      defaultColor: false,
      // 用 // [!code --/++]、// [!code highlight]、// [!code focus] 注记
      // 在语法高亮之上叠 diff / 行高亮 / 聚焦——ch04 讲 Write/Edit/diff 的刚需。
      transformers: [
        transformerNotationDiff({ matchAlgorithm: 'v3' }),
        transformerNotationHighlight({ matchAlgorithm: 'v3' }),
        transformerNotationFocus({ matchAlgorithm: 'v3' }),
        transformerFileTitle(),
        transformerTerminalPrompt(),
      ],
    },
  },
  integrations: [
    mdx(),
    react(),
  ],
})
