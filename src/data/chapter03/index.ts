import type { AcceptanceItem, DiffLine, LabStep, RunData, SourceArtifact, TroubleshootingItem } from '../lab'
import cliSession from './stages/cli.session.ts.txt?raw'
import agentFoundation from './stages/agent.foundation.ts.txt?raw'
import toolsTimeDispatch from './stages/tools.time-dispatch.ts.txt?raw'
import agentLoop from './stages/agent.loop.ts.txt?raw'
import toolsReadFile from './stages/tools.read-file.ts.txt?raw'
import typesToolError from './stages/types.tool-error.ts.txt?raw'
import agentToolErrors from './stages/agent.tool-errors.ts.txt?raw'

const added = (text: string): DiffLine => ({ type: 'added', text })
const removed = (text: string): DiffLine => ({ type: 'removed', text })
const context = (text: string): DiffLine => ({ type: 'context', text })

export const CHAPTER03_ARTIFACTS: SourceArtifact[] = [
  { id: 'cli-session', path: 'src/cli.ts', language: 'ts', stage: '共享 messages 后', content: cliSession },
  { id: 'agent-foundation', path: 'src/agent.ts', language: 'ts', stage: '迁移模型 helper 后、runAgent 前', content: agentFoundation },
  { id: 'tools-time-dispatch', path: 'src/tools.ts', language: 'ts', stage: '仅有时间工具与统一入口', content: toolsTimeDispatch },
  { id: 'agent-loop', path: 'src/agent.ts', language: 'ts', stage: '多轮循环完成、错误恢复前', content: agentLoop },
  { id: 'tools-read-file', path: 'src/tools.ts', language: 'ts', stage: '加入 read_file 后', content: toolsReadFile },
  { id: 'types-tool-error', path: 'src/types.ts', language: 'ts', stage: 'ToolResultBlock 支持 is_error', content: typesToolError },
  { id: 'agent-tool-errors', path: 'src/agent.ts', language: 'ts', stage: '本章结束：工具错误回传', content: agentToolErrors },
]

export const CHAPTER03_RUNS: RunData[] = [
  {
    id: 'loop-expectation',
    command: 'npm run dev',
    provenance: 'expected',
    expectedOutput: [
      'you> 先查上海时间，再查纽约时间',
      'tool_use> get_current_time: {"time_zone":"Asia/Shanghai"}',
      'tool_result> <上海当前时间>',
      'tool_use> get_current_time: {"time_zone":"America/New_York"}',
      'tool_result> <纽约当前时间>',
      'claude> <根据两个 tool_result 给出的回答>',
      '  · <本机 usage> · end_turn',
    ].join('\n'),
    note: '行为预期，不是成功实测；时间、轮数与 token 以读者本机响应为准。',
  },
  {
    id: 'two-city-simulation',
    command: 'npm run dev',
    provenance: 'simulated',
    expectedOutput: [
      'model: claude-haiku-4-5 (input /exit to exit)',
      'you> 先查上海时间，再查纽约时间',
      'claude> 我来帮你查上海和纽约的当前时间。',
      '  · 601 in / 123 out · tool_use',
      'tool_use> get_current_time: {"time_zone":"Asia/Shanghai"}',
      'tool_result> 2026年7月1日星期三 GMT+8 20:15:30',
      'tool_use> get_current_time: {"time_zone":"America/New_York"}',
      'tool_result> 2026年7月1日星期三 GMT-4 08:15:30',
      'claude> 好的，查询结果如下：',
      '**上海时间：** 2026年7月1日 星期三 20:15:30 (GMT+8)',
      '**纽约时间：** 2026年7月1日 星期三 08:15:30 (GMT-4)',
      '目前上海和纽约相差12小时，上海时间比纽约快12小时。',
      '  · 831 in / 106 out · end_turn',
    ].join('\n'),
    note: '由原章教学 transcript 整理；本次前端重构没有调用模型，时间与 token 不是当前实测。',
  },
  {
    id: 'read-missing-simulation',
    command: 'npm run dev',
    provenance: 'simulated',
    expectedOutput: [
      'you> 读 agent.ts，告诉我 runAgent() 是怎么运行的。',
      'tool_use> read_file: {"path":"agent.ts"}',
      'Error: ENOENT: no such file or directory, open \'agent.ts\'',
      '    at async readFileTool (/code/src/tools.ts:73:10)',
      '    at async runTool (/code/src/tools.ts:82:12)',
      '    at async runAgent (/code/src/agent.ts:99:22)',
      '  errno: -2,',
      "  code: 'ENOENT',",
      "  syscall: 'open',",
      "  path: 'agent.ts'",
      'Node.js v24.11.1',
      '（教学示例：未捕获异常使进程退出。）',
    ].join('\n'),
    note: '由原章失败 transcript 缩略整理；没有在本机重新制造这次崩溃。',
  },
  {
    id: 'recovery-simulation',
    command: 'npm run dev',
    provenance: 'simulated',
    expectedOutput: [
      'you> 读 agent.ts，告诉我 runAgent() 是怎么运行的。',
      'tool_use> read_file: {"path":"agent.ts"}',
      "tool_error> Error: ENOENT: no such file or directory, open 'agent.ts'",
      'claude> 文件不在当前目录下。让我尝试查找它可能的位置：',
      '  · 814 in / 81 out · tool_use',
      'tool_use> read_file: {"path":"./agent.ts"}',
      "tool_error> Error: ENOENT: no such file or directory, open './agent.ts'",
      'claude> 看来 agent.ts 文件不在当前工作目录中。你能提供以下信息帮助我定位文件吗？',
      '1. agent.ts 的相对路径是什么？',
      '2. 或者告诉我当前项目的目录结构？',
      '  · 932 in / 150 out · end_turn',
    ].join('\n'),
    note: '教学回放：关键行为是失败后进程仍存活并再次进入循环，不是复现这些 token 数字。',
  },
  {
    id: 'read-success-simulation',
    command: 'npm run dev',
    provenance: 'simulated',
    expectedOutput: [
      'you> agent.ts 的相对路径是 src/agent.ts。',
      'claude> 我来帮你读取这个文件。',
      '  · 693 in / 71 out · tool_use',
      'tool_use> read_file: {"path":"src/agent.ts"}',
      'tool_result> (···省略···)',
      'claude> 好的，我已经读了 src/agent.ts 文件。让我为你解释 runAgent() 的运行流程：',
      '(···省略···)',
      '简言之：模型 → 调用工具 → 接收 tool_result → 重复，直到 end_turn。',
      '  · 1759 in / 556 out · end_turn',
    ].join('\n'),
    note: '由原章 transcript 缩略整理；(···省略···) 是原章已有的显式省略，不是完整文件证据。',
  },
  {
    id: 'multi-read-simulation',
    command: 'npm run dev',
    provenance: 'simulated',
    expectedOutput: [
      'you> 读一下 src/cli.ts 和 package.json，告诉我项目怎么启动？',
      'claude> 我来帮你读一下这两个文件。',
      '  · 696 in / 111 out · tool_use',
      'tool_use> read_file: {"path":"src/cli.ts"}',
      'tool_result> (···省略···)',
      'tool_use> read_file: {"path":"package.json"}',
      'tool_result> (···省略···)',
      'claude> 根据这两个文件，这是一个基于 Claude AI 的 CLI 应用。以下是启动方式：',
      '1. 确保已安装依赖：npm install',
      '2. 创建 .env 文件并设置 ANTHROPIC_API_KEY',
      '3. 运行：npm run dev',
      '  · 1252 in / 406 out · end_turn',
    ].join('\n'),
    note: '教学回放：展示同一轮收集全部 tool_use 并返回同一条 user message；并非并发执行证明。',
  },
]

export const CHAPTER03_STEPS: LabStep[] = [
  {
    id: 'shared-history',
    file: 'src/cli.ts',
    anchor: 'REPL 外的 messages',
    title: '让对话历史覆盖整个 CLI 会话',
    why: 'answerOnce() 的局部数组会随调用结束而丢失；共享数组才能让后续请求携带完整历史。',
    sourceRef: 'cli-session',
    diff: [
      context('const messages: MessageParam[] = []'),
      removed('  await answerOnce(line)'),
      added("  messages.push({ role: 'user', content: line })"),
      added('  await runAgent(messages)'),
    ],
  },
  {
    id: 'agent-runtime',
    file: 'src/agent.ts',
    anchor: 'callModel / printMessage',
    title: '把模型调用与响应解析迁入 Agent Runtime',
    why: 'CLI 只负责人机交互；模型请求、content block 类型守卫和响应打印应由可重复执行的循环拥有。',
    sourceRef: 'agent-foundation',
    diff: [
      removed('        disable_parallel_tool_use: true'),
      added('        disable_parallel_tool_use: false'),
      added("import { runTool, tools } from './tools.js'"),
      context('async function callModel(messages: MessageParam[]): Promise<Message>'),
      context('function printMessage(message: Message): void'),
    ],
  },
  {
    id: 'tool-dispatch',
    file: 'src/tools.ts',
    anchor: 'runTool(name, input)',
    title: '用统一入口隔离工具名称与本地实现',
    why: 'runAgent() 只需按名称派发，不应该随着工具数量增加而认识每一个本地函数。',
    sourceRef: 'tools-time-dispatch',
    diff: [
      added('export async function runTool(name: string, input: unknown): Promise<string> {'),
      added("  if (name === 'get_current_time') return getCurrentTime(input)"),
      added("  throw new Error(`unknown tool: ${name}`)"),
      added('}'),
    ],
  },
  {
    id: 'loop-control',
    file: 'src/agent.ts',
    anchor: 'runAgent(messages)',
    title: '按 stop_reason 控制循环并收集全部工具调用',
    why: '客户端不能预设轮数或只取第一个 tool_use；每次响应和全部 tool_result 都必须回到同一历史。',
    sourceRef: 'agent-loop',
    evidenceRef: 'loop-expectation',
    diff: [
      added('while (true) {'),
      added('  const message = await callModel(messages)'),
      added("  messages.push({ role: 'assistant', content: message.content })"),
      added("  if (message.stop_reason === 'end_turn') return"),
      added('  const toolUses = message.content.filter(isToolUseBlock)'),
      added('  for (const toolUse of toolUses) { /* 顺序执行全部调用 */ }'),
      added("  messages.push({ role: 'user', content: toolResults })"),
      added('}'),
    ],
  },
  {
    id: 'read-file',
    file: 'src/tools.ts',
    anchor: 'tools / readFileTool / runTool',
    title: '声明、实现并派发只读文件工具',
    why: '模型需要观察本地源码；input 仍是 unknown，必须验证 path，并把描述改成相对于 cwd 的路径。',
    sourceRef: 'tools-read-file',
    evidenceRef: 'read-missing-simulation',
    diff: [
      added("import { readFile } from 'node:fs/promises'"),
      added("  name: 'read_file',"),
      added("  description: 'File path relative to the current working directory, for example \"src/index.ts\".'"),
      added('export async function readFileTool(input: unknown): Promise<string> {'),
      added("  if (typeof args.path !== 'string') throw new Error('path must be a string')"),
      added("  return await readFile(args.path, 'utf8')"),
      added('}'),
      added("  if (name === 'read_file') return await readFileTool(input)"),
    ],
  },
  {
    id: 'tool-result-error',
    file: 'src/types.ts',
    anchor: 'ToolResultBlock.is_error',
    title: '把工具失败显式编码进协议',
    why: '没有 is_error 时，模型只能猜测一段文本是不是错误；标志位让失败成为明确的 tool_result 语义。',
    sourceRef: 'types-tool-error',
    diff: [
      context('export type ToolResultBlock = {'),
      context("  type: 'tool_result'"),
      context('  tool_use_id: string'),
      context('  content: string'),
      added('  is_error?: boolean'),
      context('}'),
    ],
  },
  {
    id: 'recover-tool-error',
    file: 'src/agent.ts',
    anchor: 'for (const toolUse of toolUses)',
    title: '捕获单次工具异常并继续 Agent Loop',
    why: '一次 ENOENT 不应终止整个进程；错误文本与 is_error 要作为同一 tool_use_id 的结果送回模型。',
    sourceRef: 'agent-tool-errors',
    evidenceRef: 'recovery-simulation',
    diff: [
      removed('      const output = await runTool(toolUse.name, toolUse.input)'),
      removed('      const toolResult: ToolResultBlock = { /* 仅成功结果 */ }'),
      added('      let toolResult: ToolResultBlock'),
      added('      try {'),
      added('        const output = await runTool(toolUse.name, toolUse.input)'),
      added('        toolResult = { type: \'tool_result\', tool_use_id: toolUse.id, content: output }'),
      added('      } catch (error) {'),
      added('        const errMessage = error instanceof Error ? error.message : String(error)'),
      added('        toolResult = { type: \'tool_result\', tool_use_id: toolUse.id, content: errMessage, is_error: true }'),
      added('      }'),
      context('      toolResults.push(toolResult)'),
    ],
  },
]

export const CHAPTER03_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-03-shared-history',
    kind: 'behavior',
    statement: '同一 CLI 进程里连续追问时，模型能看到上一轮 user / assistant / tool_result 历史。',
    successCriteria: '不要重开进程；第二轮请求仍携带第一轮产生的 messages。检查客户端数组，而不是假设服务端保存了 Session。',
  },
  {
    id: 'chapter-03-loop-control',
    kind: 'behavior',
    statement: '一次任务可以跨多轮工具调用，并在 end_turn 正常退出。',
    evidenceRef: 'loop-expectation',
    successCriteria: '两个时间工具的结果都进入历史；最后出现 end_turn，且没有预设固定轮数。',
  },
  {
    id: 'chapter-03-read-file',
    kind: 'behavior',
    statement: '模型能用相对路径读取 src/agent.ts，并根据真实文件内容解释循环。',
    evidenceRef: 'read-success-simulation',
    successCriteria: '使用 src/agent.ts，而不是让模型盲猜 agent.ts；回答应来自本机文件，而非示例中的省略输出。',
  },
  {
    id: 'chapter-03-error-recovery',
    kind: 'behavior',
    statement: 'read_file 失败后进程不退出，模型收到 is_error: true 并能继续或请求路径信息。',
    evidenceRef: 'recovery-simulation',
    successCriteria: '在本机检查相同 tool_use_id 的错误 tool_result 已追加到 messages，随后 CLI 仍能接收输入。',
  },
  {
    id: 'chapter-03-parallel-reflection',
    kind: 'reflection',
    statement: '能解释“接住 parallel tool use 消息格式”与“并发执行本地函数”的区别。',
    successCriteria: '当前 filter() 收集全部调用，但 for...of + await 仍顺序执行；所有结果合并进同一条 user message。',
  },
]

export const CHAPTER03_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-03-missing-path',
    symptom: "ENOENT: no such file or directory, open 'agent.ts'",
    cause: '模型不知道 cwd 和目录结构，猜了一个没有基准的文件名；工具也尚未注入环境信息。',
    check: '先打印进程 cwd，并确认请求路径是否从项目根目录出发；不要把示例里的 /code 当作你的本机路径。',
    fix: '本轮先提供 src/agent.ts 这样的相对路径。环境感知与 cwd 抽象在 Chapter 06、08 补齐。',
    stepRef: 'read-file',
  },
  {
    id: 'chapter-03-process-exit',
    symptom: '一次工具异常后整个 CLI 退出',
    cause: 'runTool() 的异常越过 runAgent()，没有转换为 tool_result。',
    check: '确认 try/catch 位于每一次工具调用内，而不是包住整个 while 循环。',
    fix: '把错误消息写回同一 tool_use_id 的 tool_result，并设置 is_error: true，然后继续循环。',
    stepRef: 'recover-tool-error',
  },
  {
    id: 'chapter-03-no-final-response',
    symptom: '模型返回 tool_use，但 CLI 没有继续请求最终回答',
    cause: '客户端把固定第二次 callModel() 当作终点，或没有把 toolResults 追加回 messages。',
    check: '检查 assistant content 是否先保存，stop_reason 是否为 tool_use，以及所有结果是否合并为一条 user message。',
    fix: '让 while 循环依据 stop_reason 继续，直到 end_turn；未知 stop_reason 保持显式报错。',
    stepRef: 'loop-control',
  },
]

export const CHAPTER03_ARTIFACT_MAP = Object.fromEntries(
  CHAPTER03_ARTIFACTS.map((artifact) => [artifact.id, artifact]),
) as Record<string, SourceArtifact>

export const CHAPTER03_RUN_MAP = Object.fromEntries(
  CHAPTER03_RUNS.map((run) => [run.id, run]),
) as Record<string, RunData>

function assertUnique(ids: string[], kind: string) {
  if (new Set(ids).size !== ids.length) throw new Error(`Chapter 03 contains duplicate ${kind} IDs`)
}

function validateChapter03() {
  assertUnique(CHAPTER03_STEPS.map((step) => step.id), 'step')
  assertUnique(CHAPTER03_ARTIFACTS.map((artifact) => artifact.id), 'artifact')
  assertUnique(CHAPTER03_RUNS.map((run) => run.id), 'run')
  assertUnique(CHAPTER03_ACCEPTANCE.map((item) => item.id), 'acceptance')
  assertUnique(CHAPTER03_TROUBLESHOOTING.map((item) => item.id), 'troubleshooting')

  for (const step of CHAPTER03_STEPS) {
    const artifact = CHAPTER03_ARTIFACT_MAP[step.sourceRef]
    if (!artifact) throw new Error(`${step.id} has missing sourceRef ${step.sourceRef}`)
    if (artifact.path !== step.file) throw new Error(`${step.id} file/sourceRef path mismatch`)
    if (step.evidenceRef && !CHAPTER03_RUN_MAP[step.evidenceRef]) throw new Error(`${step.id} has missing evidenceRef ${step.evidenceRef}`)
    if (!step.diff.length) throw new Error(`${step.id} has an empty diff`)
  }
  for (const run of CHAPTER03_RUNS) {
    if (run.provenance === 'observed' && (!run.observedOutput || !run.environment || !run.executedAt)) {
      throw new Error(`${run.id} is observed but lacks output, environment or executedAt`)
    }
    if (run.provenance !== 'observed' && !run.expectedOutput) throw new Error(`${run.id} lacks expectedOutput`)
  }
  for (const item of CHAPTER03_ACCEPTANCE) {
    if (item.evidenceRef && !CHAPTER03_RUN_MAP[item.evidenceRef]) throw new Error(`${item.id} has missing evidenceRef ${item.evidenceRef}`)
  }
  for (const item of CHAPTER03_TROUBLESHOOTING) {
    if (item.stepRef && !CHAPTER03_STEPS.some((step) => step.id === item.stepRef)) throw new Error(`${item.id} has missing stepRef ${item.stepRef}`)
  }
}

validateChapter03()
