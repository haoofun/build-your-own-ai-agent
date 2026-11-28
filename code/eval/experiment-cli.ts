import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRuntime } from './runtime.js'
import {
  buildSchedule,
  parseFrozenPlan,
  planHash,
  verifyFrozenEnvironment,
  verifyFrozenPlan,
  type ExperimentRecord,
} from './experiment.js'
import { runAttempt } from './run-attempt.js'

const projectRoot = process.cwd()
if (!process.argv[2]) throw new Error('Usage: npm run experiment -- <plan.json>')
const planPath = path.resolve(projectRoot, process.argv[2])
if (!planPath.startsWith(`${projectRoot}${path.sep}`)) throw new Error('Plan must be inside project')
const raw = await readFile(planPath, 'utf8')
const plan = parseFrozenPlan(JSON.parse(raw), projectRoot)
const runId = `${plan.planId}-${new Date().toISOString().replace(/[-:.]/g, '')}`
const outputDirectory = path.join(projectRoot, 'eval', 'runs', runId)
const configs = await verifyFrozenPlan(projectRoot, plan, [planPath])
await mkdir(path.dirname(outputDirectory), { recursive: true })
await mkdir(outputDirectory, { recursive: false })
await writeFile(
  path.join(outputDirectory, 'experiment-plan.json'),
  raw,
  { flag: 'wx' },
)

const controller = new AbortController()
process.once('SIGINT', () => controller.abort(new Error('Experiment cancelled')))
const runtimes = {
  A: createRuntime(configs.A.config),
  B: createRuntime(configs.B.config),
  C: createRuntime(configs.C.config),
}
const experiment: ExperimentRecord = {
  schemaVersion: 1,
  plan,
  planSha256: planHash(raw),
  status: 'running',
  attempts: [],
  settledCostUsd: 0,
}
const save = async () => writeFile(
  path.join(outputDirectory, 'experiment.json'),
  `${JSON.stringify(experiment, null, 2)}\n`,
)
await save()

let thrown: unknown
try {
  for (const scheduled of buildSchedule(plan)) {
    if (experiment.settledCostUsd >= plan.maxExperimentUsd) {
      experiment.status = 'budget_exceeded'
      break
    }
    await verifyFrozenPlan(projectRoot, plan, [planPath, outputDirectory])
    const selected = configs[scheduled.configKey]
    const record = await runAttempt({
      projectRoot,
      manifestPath: path.join(
        projectRoot,
        plan.tasks.find((task) => task.id === scheduled.taskId)!.manifestPath,
      ),
      config: selected.config,
      configRaw: selected.raw,
      attemptId: scheduled.attemptId,
      outputDirectory,
      signal: controller.signal,
      dependencies: runtimes[scheduled.configKey].dependencies,
    })
    experiment.attempts.push({ ...scheduled, record })
    process.stdout.write(`${scheduled.attemptId}: ${record.status}; $${record.estimatedCostUsd.toFixed(6)}\n`)
    experiment.settledCostUsd += record.estimatedCostUsd
    await save()
    if (controller.signal.aborted) break
  }
  if (experiment.status === 'running') {
    experiment.status = controller.signal.aborted
      ? 'aborted'
      : experiment.settledCostUsd > plan.maxExperimentUsd
        ? 'budget_exceeded'
        : 'complete'
  }
  await save()
} catch (error) {
  experiment.status = 'infra_error'
  experiment.error = error instanceof Error ? error.stack ?? error.message : String(error)
  await save()
  thrown = error
}
try {
  await Promise.all(Object.values(runtimes).map((runtime) => runtime.close()))
} catch (error) {
  experiment.status = 'infra_error'
  experiment.error = error instanceof Error ? error.stack ?? error.message : String(error)
  await save()
  thrown ??= error
}
if (thrown) throw thrown
