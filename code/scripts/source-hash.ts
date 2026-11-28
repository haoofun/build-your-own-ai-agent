import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

// Content identity for the runtime under review, including uncommitted changes.
// Evidence/output files and credentials are deliberately outside this digest.
export async function sourceHash(root = process.cwd()): Promise<string> {
  const hash = createHash('sha256')
  async function visit(relative: string) {
    const entries = await readdir(path.join(root, relative), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = path.join(relative, entry.name)
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile()) { hash.update(name + '\0'); hash.update(await readFile(path.join(root, name))); hash.update('\0') }
    }
  }
  await visit('src')
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json']) {
    hash.update(name + '\0'); hash.update(await readFile(path.join(root, name))); hash.update('\0')
  }
  return hash.digest('hex')
}
