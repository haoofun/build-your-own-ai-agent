import path from 'node:path'
import { prepareExperiment } from './experiment.js'

function flag(name: string): string {
  const index = process.argv.indexOf(name)
  const value = process.argv[index + 1]
  if (index < 0 || value === undefined || value.startsWith('--')) {
    throw new Error(`Missing ${name}`)
  }
  return value
}

const projectRoot = process.cwd()
const outputPath = path.resolve(projectRoot, flag('--out'))
if (!outputPath.startsWith(`${projectRoot}${path.sep}`)) throw new Error('--out escapes project')
await prepareExperiment({
  projectRoot,
  outputPath,
  repetitions: Number(flag('--repetitions')),
  seed: Number(flag('--seed')),
  maxExperimentUsd: Number(flag('--max-usd')),
})
