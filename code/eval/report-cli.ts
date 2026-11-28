import path from 'node:path'
import { writeReport } from './report.js'

const projectRoot = process.cwd()
if (!process.argv[2]) throw new Error('Usage: npm run experiment:report -- <experiment.json>')
const experimentPath = path.resolve(projectRoot, process.argv[2])
if (!experimentPath.startsWith(`${projectRoot}${path.sep}`)) {
  throw new Error('Experiment path escapes project')
}
await writeReport(experimentPath)
