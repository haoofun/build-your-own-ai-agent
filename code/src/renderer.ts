import stringWidth from 'string-width'
import type { Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import type { AgentEvent } from './agent.js'

const ANSI = {
  reset: '\u001b[0m',
  dim: '\u001b[2m',
  bold: '\u001b[1m',
  cyan: '\u001b[36m',
  green: '\u001b[32m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  clearLine: '\r\u001b[2K',
} as const

export type OutputRenderer = {
  onEvent(event: AgentEvent): void
  close(): void
}

export type RendererOptions = {
  stdout: Writable
  stderr: Writable
  stdoutIsTTY: boolean
  columns: number
  verbose: boolean
  spinnerIntervalMs?: number
}

export function terminalText(value: string): string {
  return stripVTControlCharacters(value)
    // 保留 tab / LF，删除 CR、bell 与其余会操纵终端的 C0 控制字符。
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
}

function oneLine(value: unknown): string {
  const text = typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim()
    : JSON.stringify(value) ?? String(value)
  return terminalText(text)
}

function cropByWidth(text: string, maxWidth: number): string {
  if (stringWidth(text) <= maxWidth) return text

  let result = ''
  const graphemes = new Intl.Segmenter('en', {
    granularity: 'grapheme',
  }).segment(text)
  for (const { segment } of graphemes) {
    if (stringWidth(result + segment + '…') > maxWidth) break
    result += segment
  }
  return `${result}…`
}

function toolSummary(event: Extract<AgentEvent, {
  type: 'tool_end'
}>, columns: number): string {
  const prefix = event.result.isError ? 'failed' : 'done'
  const content = oneLine(event.result.content) || '(empty result)'
  return cropByWidth(
    `${terminalText(event.name)} ${prefix}: ${content}`,
    Math.max(24, columns - 4),
  )
}

function diffFrom(details: unknown): string | undefined {
  if (
    details !== null &&
    typeof details === 'object' &&
    'diff' in details &&
    typeof details.diff === 'string'
  ) {
    return terminalText(details.diff)
  }
  return undefined
}

class MarkdownStream {
  private pending = ''
  private inFence = false

  constructor(private readonly write: (text: string) => void) {}

  push(delta: string): void {
    this.pending += delta
    const lines = this.pending.split('\n')
    this.pending = lines.pop() ?? ''
    for (const line of lines) this.write(this.formatLine(line) + '\n')
  }

  flush(): void {
    if (this.pending !== '') this.write(this.formatLine(this.pending))
    this.pending = ''
  }

  private formatLine(line: string): string {
    if (line.trimStart().startsWith('```')) {
      this.inFence = !this.inFence
      return `${ANSI.dim}${line}${ANSI.reset}`
    }
    if (this.inFence) return line

    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) return `${ANSI.bold}${heading[2]}${ANSI.reset}`

    const list = /^(\s*)([-*]|\d+\.)\s+(.+)$/.exec(line)
    if (list) {
      return `${list[1]}${ANSI.cyan}${list[2]}${ANSI.reset} ${this.inline(list[3])}`
    }
    return this.inline(line)
  }

  private inline(line: string): string {
    return line
      .replace(/`([^`]+)`/g, `${ANSI.cyan}$1${ANSI.reset}`)
      .replace(/\*\*([^*]+)\*\*/g, `${ANSI.bold}$1${ANSI.reset}`)
  }
}

function createSpinner(stderr: Writable, intervalMs: number) {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let timer: NodeJS.Timeout | undefined
  let index = 0

  const stop = () => {
    if (!timer) return
    clearInterval(timer)
    timer = undefined
    stderr.write(ANSI.clearLine)
  }

  const start = () => {
    if (timer) return
    stderr.write(`${ANSI.dim}${frames[index]} thinking${ANSI.reset}`)
    timer = setInterval(() => {
      index = (index + 1) % frames.length
      stderr.write(
        `${ANSI.clearLine}${ANSI.dim}${frames[index]} thinking${ANSI.reset}`,
      )
    }, intervalMs)
    timer.unref()
  }

  return { start, stop }
}

export function createTtyRenderer(
  options: RendererOptions,
): OutputRenderer {
  const markdown = new MarkdownStream((text) => {
    options.stdout.write(text)
  })
  const spinner = createSpinner(
    options.stderr,
    options.spinnerIntervalMs ?? 80,
  )
  spinner.start()

  return {
    onEvent(event) {
      switch (event.type) {
        case 'task_event':
          if (event.event.type === 'tool_start' || event.event.type === 'run_end') {
            options.stderr.write(`[task ${terminalText(event.taskId)}] ${terminalText(event.event.type === 'tool_start' ? event.event.name : event.event.reason)}\n`)
          }
          return
        case 'text_delta':
          spinner.stop()
          markdown.push(terminalText(event.text))
          return
        case 'tool_start':
          spinner.stop()
          markdown.flush()
          options.stderr.write(
            `\n${ANSI.dim}tool> ${terminalText(event.name)} ${oneLine(event.input)}${ANSI.reset}\n`,
          )
          return
        case 'tool_end': {
          spinner.stop()
          const color = event.result.isError ? ANSI.red : ANSI.green
          options.stderr.write(
            `${color}${toolSummary(event, options.columns)}${ANSI.reset}\n`,
          )
          const diff = diffFrom(event.result.details)
          if (diff) options.stdout.write(`${diff}\n`)
          if (options.verbose && !diff) {
            options.stdout.write(
              `${terminalText(event.result.content)}\n`,
            )
          }
          spinner.start()
          return
        }
        case 'model_retry':
          spinner.stop()
          options.stderr.write(
            `${ANSI.yellow}retry> attempt ${event.attempt} in ${event.delayMs}ms${ANSI.reset}\n`,
          )
          spinner.start()
          return
        case 'context_usage':
          return
        case 'compaction_start':
          spinner.stop()
          options.stderr.write(`${ANSI.dim}context> compacting${ANSI.reset}\n`)
          return
        case 'compaction_end':
          options.stderr.write(
            `${ANSI.dim}context> ${event.beforeTokens} → ${event.afterTokens} tokens${ANSI.reset}\n`,
          )
          spinner.start()
          return
        case 'run_end':
          spinner.stop()
          markdown.flush()
          options.stderr.write(
            `\n${ANSI.dim}${event.reason} · ${event.usageDelta.inputTokens} in / ${event.usageDelta.outputTokens} out${ANSI.reset}\n`,
          )
          if (event.reason === 'failed') {
            options.stderr.write(
              `${ANSI.red}error> ${terminalText(`${event.error.code}: ${event.error.message}`)}${ANSI.reset}\n`,
            )
          }
      }
    },
    close() {
      spinner.stop()
      markdown.flush()
    },
  }
}

export function createPlainRenderer(
  options: RendererOptions,
): OutputRenderer {
  let textStarted = false

  return {
    onEvent(event) {
      switch (event.type) {
        case 'task_event':
          if (event.event.type === 'tool_start' || event.event.type === 'run_end') {
            options.stderr.write(`[task ${terminalText(event.taskId)}] ${terminalText(event.event.type === 'tool_start' ? event.event.name : event.event.reason)}\n`)
          }
          return
        case 'text_delta':
          options.stdout.write(terminalText(event.text))
          textStarted = true
          return
        case 'tool_start':
          options.stdout.write(
            `${textStarted ? '\n' : ''}tool_start> ${terminalText(event.name)} ${oneLine(event.input)}\n`,
          )
          textStarted = false
          return
        case 'tool_end':
          options.stdout.write(
            `tool_end> ${toolSummary(event, Number.MAX_SAFE_INTEGER)}\n`,
          )
          if (options.verbose) {
            options.stdout.write(
              `${terminalText(event.result.content)}\n`,
            )
          }
          return
        case 'model_retry':
          options.stdout.write(
            `model_retry> attempt=${event.attempt} delay_ms=${event.delayMs}\n`,
          )
          return
        case 'context_usage':
          return
        case 'compaction_start':
          options.stdout.write('compaction_start>\n')
          return
        case 'compaction_end':
          options.stdout.write(
            `compaction_end> before=${event.beforeTokens} after=${event.afterTokens}\n`,
          )
          return
        case 'run_end':
          options.stdout.write(
            `${textStarted ? '\n' : ''}run_end> reason=${event.reason} input=${event.usageDelta.inputTokens} output=${event.usageDelta.outputTokens}${event.reason === 'failed' ? ` error=${JSON.stringify(event.error)}` : ''}\n`,
          )
          textStarted = false
      }
    },
    close() {},
  }
}

export function createSafeRenderer(
  options: RendererOptions,
  createPrimary: (options: RendererOptions) => OutputRenderer =
    createTtyRenderer,
): OutputRenderer {
  const fallback = createPlainRenderer({
    ...options,
    stdoutIsTTY: false,
  })
  let current = fallback
  let degraded = !options.stdoutIsTTY

  const report = (error: unknown) => {
    try {
      const message = terminalText(
        error instanceof Error ? error.message : String(error),
      )
      options.stderr.write(
        `renderer_error> ${message}; using plain output\n`,
      )
    } catch {}
  }

  if (options.stdoutIsTTY) {
    try {
      current = createPrimary(options)
    } catch (error) {
      degraded = true
      report(error)
    }
  }

  const degrade = (error: unknown) => {
    if (degraded) return
    degraded = true
    try {
      current.close()
    } catch {}
    current = fallback
    report(error)
  }

  return {
    onEvent(event) {
      try {
        current.onEvent(event)
      } catch (error) {
        degrade(error)
        // primary 可能已经写出这个 event 的前半段；不重放，避免重复。
        // 从下一事件开始由 plain renderer 接管。
      }
    },
    close() {
      try {
        current.close()
      } catch (error) {
        degrade(error)
      }
    },
  }
}
