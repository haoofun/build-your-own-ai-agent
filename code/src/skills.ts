import type Anthropic from '@anthropic-ai/sdk'
import type { ExecutionEnv } from './env.js'

export const MAX_SKILL_CHARS = 64_000
export const MAX_LOADED_SKILLS = 8
export const MAX_TOTAL_SKILL_CHARS = 128_000

export type LoadSkillResult = {
  loaded: boolean
  characters: number
  skills: string[]
}

export function parseSkillList(
  value: unknown,
): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  if (value.length > MAX_LOADED_SKILLS) return undefined

  const skills: string[] = []
  const seen = new Set<string>()
  let totalCharacters = 0

  for (const item of value) {
    if (
      typeof item !== 'string' ||
      item.trim() === '' ||
      item.length > MAX_SKILL_CHARS ||
      seen.has(item)
    ) return undefined

    totalCharacters += item.length
    if (totalCharacters > MAX_TOTAL_SKILL_CHARS) return undefined
    seen.add(item)
    skills.push(item)
  }

  return skills
}

export async function loadSkill(
  currentSkills: readonly string[],
  skillPath: string,
  env: ExecutionEnv,
  signal: AbortSignal,
): Promise<LoadSkillResult> {
  if (skillPath.trim() === '') {
    throw new Error('usage: /skill <path>')
  }

  const absoluteSkillPath = env.absolutePath(skillPath)
  const body = await env.readFile(absoluteSkillPath, signal)
  if (body.trim() === '') {
    throw new Error(`Skill is empty: ${skillPath}`)
  }
  if (body.length > MAX_SKILL_CHARS) {
    throw new Error(
      `Skill exceeds ${MAX_SKILL_CHARS} characters: ${skillPath}`,
    )
  }

  if (currentSkills.includes(body)) {
    return {
      loaded: false,
      characters: body.length,
      skills: [...currentSkills],
    }
  }
  if (currentSkills.length >= MAX_LOADED_SKILLS) {
    throw new Error(
      `A Session can load at most ${MAX_LOADED_SKILLS} Skills`,
    )
  }
  const totalCharacters = currentSkills.reduce(
    (total, skill) => total + skill.length,
    0,
  )
  if (totalCharacters + body.length > MAX_TOTAL_SKILL_CHARS) {
    throw new Error(
      `Loaded Skills exceed ${MAX_TOTAL_SKILL_CHARS} total characters`,
    )
  }

  return {
    loaded: true,
    characters: body.length,
    skills: [...currentSkills, body],
  }
}

function formatSkills(skills: readonly string[]): string {
  if (skills.length === 0) return ''

  const bodies = skills.map(
    (body, index) =>
      `<loaded-skill index="${index + 1}">\n` +
      `${body}\n` +
      `</loaded-skill>`,
  )

  return `# User-loaded Skills\n${bodies.join('\n\n')}`
}

// buildSystemPrompt 保持第 11 章不变：只有基础行为与 breakpoint。
// Skill 不进 system，改为在加载那一刻追加一条消息。

export function skillMessages(
  skills: readonly string[],
): Anthropic.MessageParam[] {
  const text = formatSkills(skills)
  if (!text) return []

  return [{ role: 'user', content: [{ type: 'text', text }] }]
}
