import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { sha256 } from './manifest.js'

const REQUIRED = [
  'part3-cache-hit',
  'part3-compaction-dual-needle',
  'part3-pricing-real-usage',
  'part5-sdk-v2-typecheck',
  'part5-skills-live-run',
  'part5-mcp-e2e',
] as const

export type EvidenceInput = {
  id: typeof REQUIRED[number]
  sourcePart: 3 | 5
  sourceArtifact: string
  unifiedArtifact: string
}

function artifactPath(projectRoot: string, file: string): string {
  const root = path.resolve(projectRoot)
  const absolute = path.resolve(root, file)
  const relative = path.relative(root, absolute)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Evidence path escapes project: ${file}`)
  }
  return absolute
}

export async function freezeEvidence(options: {
  projectRoot: string
  inputs: EvidenceInput[]
  outputPath: string
  now?: () => Date
}): Promise<void> {
  if (options.inputs.length !== REQUIRED.length) {
    throw new Error(`Expected exactly ${REQUIRED.length} evidence entries`)
  }
  const byId = new Map(options.inputs.map((item) => [item.id, item]))
  if (byId.size !== REQUIRED.length) throw new Error('Duplicate evidence id')
  const frozen = []
  for (const id of REQUIRED) {
    const input = byId.get(id)
    if (!input) throw new Error(`Missing evidence: ${id}`)
    const expectedPart = id.startsWith('part3-') ? 3 : 5
    if (input.sourcePart !== expectedPart) {
      throw new Error(`Wrong source Part for ${id}`)
    }
    const [source, unified] = await Promise.all([
      readFile(artifactPath(options.projectRoot, input.sourceArtifact)),
      readFile(artifactPath(options.projectRoot, input.unifiedArtifact)),
    ])
    frozen.push({
      ...input,
      sourceSha256: sha256(source),
      unifiedSha256: sha256(unified),
    })
  }
  await writeFile(artifactPath(options.projectRoot, options.outputPath), `${JSON.stringify({
    schemaVersion: 1,
    frozenAt: (options.now?.() ?? new Date()).toISOString(),
    evidence: frozen,
  }, null, 2)}\n`, { flag: 'wx' })
}
