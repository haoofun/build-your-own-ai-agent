import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { sourceHash } from './source-hash.js'
const exec = promisify(execFile)
const root = process.cwd()
const dir = await mkdtemp(path.join(os.tmpdir(), 'byoaa-installed-'))
const file = path.resolve(process.argv[2] ?? `evidence/package-smoke-${process.versions.node}.json`)
try {
  const packed = JSON.parse((await exec('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', dir])).stdout)[0]
  const tarball = path.join(dir, packed.filename)
  const prefix = path.join(dir, 'prefix')
  await exec('npm', ['install', '--global', '--prefix', prefix, '--ignore-scripts', '--offline', tarball], { timeout: 60_000 })
  const fixture = path.join(dir, 'fixture')
  await mkdir(fixture)
  await writeFile(path.join(fixture, 'input.txt'), 'BYOAA_OFFLINE_SMOKE_NEEDLE\n')
  const cli = path.join(prefix, 'bin', 'byoaa')
  const env = { PATH: process.env.PATH, HOME: fixture, NO_COLOR: '1' }
  const help = await exec(cli, ['--help'], { cwd: fixture, env })
  assert.match(help.stdout, /\/skill/)
  const result = await exec(cli, ['--offline-smoke'], { cwd: fixture, env })
  assert.match(result.stdout, /BYOAA_OFFLINE_SMOKE_OK/)
  assert.doesNotMatch(result.stdout, /\x1b/)
  const evidence = {
    status: 'pass', capturedAt: new Date().toISOString(), node: process.version,
    sourceTreeSha256: await sourceHash(root), tarballSha256: createHash('sha256').update(await readFile(tarball)).digest('hex'),
    tarballBytes: packed.size, installation: 'fresh temporary global prefix; cached registry dependencies; no credentials',
    help: help.stdout, stdout: result.stdout, stderr: result.stderr,
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' })
  process.stdout.write(JSON.stringify({ status: 'pass', node: process.version, tarballBytes: packed.size, artifact: file }) + '\n')
} finally { await rm(dir, { recursive: true, force: true }) }
