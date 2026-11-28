import readline from 'node:readline'
import type { Readable, Writable } from 'node:stream'

export class InputClosedError extends Error {}

// One reader for both normal prompts and approval. Buffer piped lines while a
// model call is in flight; never run a second readline iterator beside question.
export function createTerminalInput(input: Readable, output: Writable, terminal: boolean) {
  const rl = readline.createInterface({ input, output, terminal })
  const queue: string[] = []
  let ended = false
  let pending: { resolve(line: string): void; reject(error: unknown): void } | undefined
  rl.on('line', (line) => {
    if (pending) {
      const current = pending
      pending = undefined
      current.resolve(line)
    } else queue.push(line)
  })
  rl.on('close', () => {
    ended = true
    pending?.reject(new InputClosedError('Input closed'))
    pending = undefined
  })
  return {
    onInterrupt(handler: () => void) { rl.on('SIGINT', handler) },
    close() { rl.close() },
    async question(prompt: string, options: { signal?: AbortSignal } = {}): Promise<string> {
      const signal = options.signal
      signal?.throwIfAborted()
      if (pending) throw new Error('Concurrent terminal reads are not supported')
      if (prompt) output.write(prompt)
      if (queue.length) return queue.shift()!
      if (ended) throw new InputClosedError('Input closed')
      return await new Promise<string>((resolve, reject) => {
        const cleanup = () => signal?.removeEventListener('abort', abort)
        const abort = () => {
          pending = undefined
          cleanup()
          reject(signal?.reason)
        }
        pending = {
          resolve(line) { cleanup(); resolve(line) },
          reject(error) { cleanup(); reject(error) },
        }
        signal?.addEventListener('abort', abort, { once: true })
      })
    },
  }
}
