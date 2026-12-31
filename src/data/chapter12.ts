import type { AcceptanceItem, TroubleshootingItem } from './lab'

export const CHAPTER12_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-12-legal-cut',
    kind: 'behavior',
    statement: '压缩切点不会拆散 tool_use / tool_result 或单条 assistant 消息内的思考块。',
    successCriteria: '配对故障注入不会产生孤儿 tool_result；要丢弃或保留时都以完整消息和完整工具往返为单位。',
  },
  {
    id: 'chapter-12-summary-validation',
    kind: 'behavior',
    statement: '空摘要、截断、工具调用或非 end_turn 的总结响应都不会混入历史。',
    successCriteria: '逐类注入异常 summary 响应，压缩被拒绝；总结流不向终端回显，失败按本章约定收尾。',
  },
  {
    id: 'chapter-12-hard-facts',
    kind: 'behavior',
    statement: 'rootTask、当前 pinned 快照和已 settle 工具事实由程序确定性重建。',
    successCriteria: '压缩后原始任务原文恰好保留一份；previous 传 undefined 以物化当前快照；已执行事实不依赖模型记忆。',
  },
  {
    id: 'chapter-12-reduction-guard',
    kind: 'behavior',
    statement: '压缩后重新计数，输入必须下降并回到触发线以下。',
    successCriteria: 'reserveTokens 与 keepRecentTokens 有明确间隔；无收益或仍超线时不会把坏结果当成成功继续。',
  },
  {
    id: 'chapter-12-summary-usage',
    kind: 'behavior',
    statement: '总结请求自身的 token 与缓存开销进入同一份会话账单。',
    successCriteria: 'usageDelta 同时包含主请求和总结调用；cache_read 与 cache_creation 不被混成单一输入数字。',
  },
  {
    id: 'chapter-12-root-task-type',
    kind: 'reflection',
    statement: '能解释为什么只有纯字符串 user message 才能作为本课程的 rootTask。',
    successCriteria: 'context 更新、模式通知、Skill 和 tool_result 不会被误认为任务；索引对不上会显式失败。',
  },
]

export const CHAPTER12_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-12-orphan-tool-result',
    symptom: '压缩后的第一次请求因孤儿 tool_result 或 thinking 块返回 400',
    cause: '按最近 N 条或消息内部块粗暴切割，拆开了工具配对或思考块不变量。',
    check: '打印切点两侧完整消息，核对每个 tool_result 的 tool_use_id 和 assistant content 是否完整保留。',
    fix: '只枚举合法消息边界，排除以 tool_result 开头的切点；不拆开 assistant content 数组。',
  },
  {
    id: 'chapter-12-compacts-every-turn',
    symptom: '每一轮都再次触发压缩，延迟和费用反而上升',
    cause: 'reserveTokens 与 keepRecentTokens 共用阈值，或压缩后没有验证实际收益。',
    check: '分别记录触发线、保留尾部、压缩前后 count current input 以及 summary usage。',
    fix: '给触发余量和近期保留量设置明确间隔；重组后重新计数，必须下降且低于触发线。',
  },
  {
    id: 'chapter-12-lost-current-context',
    symptom: '压缩后模型忘记项目规则、当前环境或最初任务',
    cause: '初始快照被压掉，而差分器因磁盘未变化不再发送；rootTask 只交给自由摘要。',
    check: '检查重建消息是否含全量 pinned、原始 rootTask 和已 settle 工具事实，并统计 rootTask 出现次数。',
    fix: '用 previous = undefined 物化当前 ContextSnapshot；由程序逐字放回 rootTask，并确定性拼接工具事实。',
  },
]
