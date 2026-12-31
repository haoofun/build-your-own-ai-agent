import type { AcceptanceItem, RunData, TroubleshootingItem } from './lab'

export const CHAPTER02_TIME_QUERY_RUN: RunData = {
  id: 'chapter-02-time-query',
  command: 'npm run dev',
  provenance: 'simulated',
  expectedOutput: [
    'model: claude-haiku-4-5 (input /exit to exit)',
    'you> 上海现在几点？',
    '  · 386 in / 52 out · tool_use',
    'tool_use> get_current_time: {"time_zone":"Asia/Shanghai"}',
    'tool_result> 2026年7月1日星期三 GMT+8 13:30:30',
    'claude> 上海现在是 **2026年7月1日 星期三 13:30:30**（下午1点30分30秒）。',
    '  · 478 in / 40 out · end_turn',
  ].join('\n'),
  note: '由原章教学 transcript 整理；本次前端迁移没有调用模型，时间、token 与模型路径都不是当前实测。',
}

export const CHAPTER02_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-02-tool-declaration',
    kind: 'behavior',
    statement: '模型能根据 tools 声明提出一次 get_current_time 调用。',
    evidenceRef: CHAPTER02_TIME_QUERY_RUN.id,
    successCriteria: '第一次响应包含 tool_use，name 为 get_current_time，input 含 IANA time_zone，并有本次调用的 id。',
  },
  {
    id: 'chapter-02-input-validation',
    kind: 'reflection',
    statement: '能解释为什么 JSON Schema 不能替代运行时参数验证。',
    successCriteria: 'input 先经 asObject 排除 null、数组和非对象，再单独确认 time_zone 是 string；as 不断言运行时有效性。',
  },
  {
    id: 'chapter-02-tool-roundtrip',
    kind: 'behavior',
    statement: '本地结果能通过相同 tool_use_id 回传，并触发第二次模型请求。',
    evidenceRef: CHAPTER02_TIME_QUERY_RUN.id,
    successCriteria: '第二次 messages 同时包含原始 user、完整 assistant content 和 tool_result；最终响应来自真实本地时间字符串。',
  },
  {
    id: 'chapter-02-single-round-boundary',
    kind: 'reflection',
    statement: '能指出 answerOnce 与真正 agent loop 的边界。',
    successCriteria: '当前只取第一次响应中的一个 tool_use；第二次响应若再次请求工具不会继续，且对话历史没有跨 prompt 共享。',
  },
]

export const CHAPTER02_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-02-no-tool-use',
    symptom: '模型直接回答时间，没有返回 tool_use',
    cause: '工具定义没有进入请求体，或 description / tool_choice 没让模型理解何时调用。',
    check: '打印完整响应和请求体，确认 tools、tool_choice.type 与 stop_reason，不要只筛选 text block。',
    fix: '把 tools 放进 callModel 请求体并保持 type: auto；用“上海现在几点？”这类必须观察当前时间的输入测试。',
  },
  {
    id: 'chapter-02-invalid-input',
    symptom: 'getCurrentTime 抛出 input / time_zone 类型错误',
    cause: '模型输出属于外部 unknown 数据，JSON Schema 不会在本机执行 TypeScript 类型收窄。',
    check: '记录 toolUse.input 的实际 JSON，依次检查是否为普通对象、time_zone 是否存在且为字符串。',
    fix: '保留 asObject 与 string 检查；IANA 名称无效时 Intl 仍可能抛 RangeError，后续章节会把工具异常编码回 tool_result。',
  },
  {
    id: 'chapter-02-unknown-tool',
    symptom: '程序抛出 unknown tool',
    cause: '模型返回的 name 与本地声明或派发分支不一致。',
    check: '对比 toolUse.name、tools[0].name 和 answerOnce 中允许的字符串。',
    fix: '统一使用 get_current_time；不要静默执行名称相近的其他函数。',
  },
]
