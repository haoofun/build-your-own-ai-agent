import { defineCollection, z } from 'astro:content'
import { glob } from 'astro/loaders'

const docs = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/docs' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    // draft 页：仅 dev 可见，生产构建排除（见 src/pages/[...slug].astro）。
    // 用于设计样章等不进正式章节的页面。
    draft: z.boolean().optional(),
  }),
})

export const collections = { docs }
