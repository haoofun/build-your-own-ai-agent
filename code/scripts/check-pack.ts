import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_TARBALL_BYTES = 2 * 1024 * 1024
const REQUIRED = new Set([
  'package.json',
  'README.md',
  'LICENSE',
  'dist/cli.js',
])
const SENSITIVE = /(?:^|\/)(?:\.env(?:\..*)?|\.byoaa-mcp\.json|.*\.(?:pem|key|jsonl)|sessions?|runs?)(?:\/|$)/i
const FORBIDDEN_DIST = /(?:\.map$|\.test\.js$|(?:^|\/)(?:__fixtures__|fixtures?)(?:\/|$))/i

type PackResult = {
  size: number
  files: Array<{ path: string; size: number }>
}

const { stdout } = await execFileAsync('npm', [
  'pack',
  '--json',
  '--dry-run',
  '--ignore-scripts',
])
const parsed = JSON.parse(stdout) as PackResult[]
assert.equal(parsed.length, 1)
const pack = parsed[0]
assert.ok(pack.size <= MAX_TARBALL_BYTES, `tarball is ${pack.size} bytes`)

const paths = new Set(pack.files.map((file) => file.path))
for (const required of REQUIRED) {
  assert.ok(paths.has(required), `missing ${required}`)
}
for (const file of pack.files) {
  assert.ok(
    file.path === 'package.json' ||
      file.path === 'README.md' ||
      file.path === 'LICENSE' ||
      file.path.startsWith('dist/'),
    `unexpected tarball file: ${file.path}`,
  )
  assert.doesNotMatch(file.path, SENSITIVE)
  assert.doesNotMatch(file.path, FORBIDDEN_DIST)
}

process.stdout.write(
  `pack ok: ${pack.files.length} files, ${pack.size} bytes\n`,
)
