import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { freezeEvidence, type EvidenceInput } from './evidence.js'

const projectRoot = process.cwd()
const input = process.argv[2]
const output = process.argv[3]
if (!input || !output) {
  throw new Error('Usage: npm run evidence:freeze -- <inputs.json> <index.json>')
}
const raw = JSON.parse(await readFile(path.resolve(projectRoot, input), 'utf8'))
if (!Array.isArray(raw)) throw new Error('Evidence input must be an array')
await freezeEvidence({
  projectRoot,
  inputs: raw as EvidenceInput[],
  outputPath: output,
})
