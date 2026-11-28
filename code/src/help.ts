const SLASH_COMMANDS = [
  ['/help', 'Show this help.'],
  ['/plan [off]', 'Enter planning, or leave it with /plan off.'],
  ['/cost', 'Show cumulative token usage and estimated cost.'],
  ['/context', 'Show current context watermark and tool definition size.'],
  ['/compact', 'Compact the current conversation now.'],
  ['/resume <file>', 'Resume a saved JSONL Session.'],
  ['/skill <path>', 'Load one trusted Skill into this Session.'],
  ['/exit', 'Exit the CLI between prompts.'],
] as const

export function formatHelp(): string {
  return [
    'Usage: byoaa [--verbose] [--help]',
    'Options: --prompt <task> --session <file> --model <id> --max-turns <n>',
    '         --verbose --no-mcp --offline-smoke --version',
    'Piped input never auto-approves tools. Session files are local and contain conversation text.',
    '',
    'Slash commands:',
    ...SLASH_COMMANDS.map(
      ([command, description]) =>
        `  ${command.padEnd(18)} ${description}`,
    ),
  ].join('\n')
}
