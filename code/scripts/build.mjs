import { rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true })
const result = spawnSync('tsc', ['-p', 'tsconfig.build.json'], { stdio: 'inherit', shell: false })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
