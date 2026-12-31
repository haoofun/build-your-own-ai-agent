import type { RolloutEntry } from './rollout'

export const STATE_ROLLOUT: Record<string, RolloutEntry> = {
  '10-token-budget': {
    mission: {
      chapterId: '10-token-budget',
      outcome: '分开核算窗口水位与累计成本，并在工具结果进入历史前完成分页和有界截断',
      prerequisites: ['Chapter 07 的 usageDelta', 'Chapter 08 的 afterToolCall 管线', 'Chapter 09 的取消与重试边界'],
      buildState: 'COUNT · PAGE · TRUNCATE',
    },
    acceptance: [
      { id: 'chapter-10-window-truth', kind: 'behavior', statement: '下一轮水位与历史累计成本使用不同数据源。', successCriteria: '发送前用 count_tokens 预估；last observed input 合并三个输入桶；usage ledger 只用于累计费用，不判断窗口余量。' },
      { id: 'chapter-10-read-pagination', kind: 'behavior', statement: 'read_file 能按行与字符预算分页并读到下一页。', successCriteria: '页码、范围和是否有后续内容明确；不会一次把超大文件全部塞入 messages。' },
      { id: 'chapter-10-after-tool-cap', kind: 'behavior', statement: 'afterToolCall 对所有工具结果执行统一兜底截断。', successCriteria: '首尾保留、省略计数和原始 details 边界明确；read_file 分页与最终兜底不互相替代。' },
      { id: 'chapter-10-usage-accounting', kind: 'behavior', statement: '已完成请求的 usage 只合并一次，重试与取消不制造虚假账本。', successCriteria: 'cache_read、cache_creation 与普通 input 分桶累计；未结算请求不冒充真实用量。' },
    ],
    troubleshooting: [
      { id: 'chapter-10-ledger-as-window', symptom: '累计 token 很少却提示超窗，或累计很高却仍误判窗口充足', cause: '把只增不减的费用账本当成当前 messages 的真实体积。', check: '分别打印 count_tokens、last observed input 和 usageTotals。', fix: '窗口判断使用当前请求计数与最近真实响应；累计账本只用于费用和预算。' },
      { id: 'chapter-10-output-flood', symptom: '一次 read_file 或 bash 输出塞满上下文', cause: '没有分页、工具各自截断不一致，或 afterToolCall 在消息提交之后执行。', check: '记录工具原始长度、截断后长度、省略数量和写入 messages 的最终 content。', fix: 'read_file 先分页，所有结果再在 afterToolCall 统一截断；保留足够首尾与省略标记供模型继续定位。' },
    ],
    recap: { gainedCapability: 'agent 能分开核算累计 token 成本与下一轮窗口水位，并通过 read_file 分页和 afterToolCall 双重防线限制单次超大输出。', unresolvedBoundary: '计数与截断降低成本却不减少稳定前缀的重复传输；缓存读写和动态上下文还需要独立设计。', nextChapterId: '11-prompt-caching', nextTitle: 'Chapter 11 · prompt caching：稳定前缀与差分上下文' },
  },
  '11-prompt-caching': {
    mission: {
      chapterId: '11-prompt-caching',
      outcome: '固定可缓存前缀，把易变项目与运行时快照改成按需追加的差分消息',
      prerequisites: ['Chapter 06 的环境快照', 'Chapter 10 的分桶 usage', 'Messages API 的顺序与前缀语义'],
      buildState: 'STABLE PREFIX · DELTA CONTEXT',
    },
    acceptance: [
      { id: 'chapter-11-stable-prefix', kind: 'behavior', statement: 'tools 与 constant system 在请求间逐字稳定，并有明确 cache_control 断点。', successCriteria: '易变 cwd、Git、时间和项目指令不进入稳定 system；断点后的历史保持连续真前缀。' },
      { id: 'chapter-11-context-delta', kind: 'behavior', statement: '只有 project 或 runtime 变化时才追加对应 context replacement。', successCriteria: '首轮包含 project + runtime + user；环境未变只追加 user；CLAUDE.md 与分支 / 目录变化分别触发正确替换。' },
      { id: 'chapter-11-cache-usage', kind: 'behavior', statement: '缓存读取、新尾部写入与普通输入在账单中分别保留。', successCriteria: '不会把 cache_read 当成免费新输入，也不会把 cache_creation 与 cache_read 合并掩盖冷热差异。' },
      { id: 'chapter-11-cache-invalidation', kind: 'reflection', statement: '能解释为什么修改稳定前缀会使后续缓存失效。', successCriteria: '缓存按 tools → system → messages 的累积前缀匹配；中间删除或改字会影响其后的匹配。' },
    ],
    troubleshooting: [
      { id: 'chapter-11-cache-miss', symptom: '每轮都出现大量 cache_creation，几乎没有 cache_read', cause: '动态时间、cwd 或项目状态被放进稳定前缀，或工具 / system 逐字变化。', check: '对相邻请求的 tools、system 和 messages 前缀做逐字 diff，并查看 TTL。', fix: '固定基础 system 和断点，把动态事实移到断点后差分消息；不要靠刷新缓存时间掩盖前缀漂移。' },
      { id: 'chapter-11-stale-project', symptom: 'CLAUDE.md、分支或 cwd 已变化，模型仍使用旧环境', cause: '快照比较漏掉字段，或只在 system 初始化时读取一次。', check: '对比当前 ContextSnapshot、上一个快照与实际追加的 context message。', fix: '每轮重新读取并分别 diff project / runtime；变化时追加完整 replacement，未变化时不重复发送。' },
    ],
    recap: { gainedCapability: '静态 system 前缀与增长中的对话历史可以稳定命中 Prompt Cache，易变项目规则与 Git 状态改为在断点后按需追加差分消息。', unresolvedBoundary: '缓存降低重复输入单价，却不减少窗口体积；长历史仍需合法、有损且可验证的 compaction。', nextChapterId: '12-compaction', nextTitle: 'Chapter 12 · 上下文压缩：compaction' },
  },
  '13-session': {
    mission: {
      chapterId: '13-session',
      outcome: '把已结算对话与用量保存为带 cwd 的线性 JSONL 快照，并安全处理半写尾行',
      prerequisites: ['Chapter 07 的 committed RunResult', 'Chapter 10 的 usageTotals', 'Chapter 12 的压缩后消息结构'],
      buildState: 'APPEND · FSYNC · RESTORE',
    },
    acceptance: [
      { id: 'chapter-13-settled-snapshot', kind: 'behavior', statement: '每轮 prompt settle 后追加完整快照，写盘成功才替换内存状态。', successCriteria: 'snapshot 包含 cwd、savedAt、messages 和 usageTotals；失败写入不会让 current SessionState 假装保存成功。' },
      { id: 'chapter-13-torn-tail', kind: 'behavior', statement: '只有最后物理行的半写 JSON 能回退到上一份完整快照。', successCriteria: '损坏尾行产生 warning 并恢复倒数第二行；中间坏行或完整但不合法 JSON 直接失败。' },
      { id: 'chapter-13-cwd-guard', kind: 'behavior', statement: '恢复时严格校验 cwd 与白名单状态结构。', successCriteria: '跨目录误用、非法字段、approvalMemory 等不应恢复的数据被拒绝或丢弃。' },
      { id: 'chapter-13-side-effect-boundary', kind: 'reflection', statement: '能解释恢复快照不会回滚文件和外部命令副作用。', successCriteria: 'JSONL 只恢复对话与账本；会话授权记忆不跨进程，已发生的磁盘与进程效果需要另行处理。' },
    ],
    troubleshooting: [
      { id: 'chapter-13-corrupt-jsonl', symptom: '启动时 JSONL 解析失败或静默回到空会话', cause: '把半写尾行与中间脏数据混为一谈，或解析失败时直接忽略全部历史。', check: '定位最后一个非空物理行，区分 JSON 半截与完整但 schema 非法。', fix: '仅对末尾半写行回退上一份并 warning；其他损坏显式停止，避免静默丢历史。' },
      { id: 'chapter-13-wrong-workspace', symptom: '在另一个目录恢复了旧对话和旧用量', cause: '快照没有绑定 cwd，或加载时未校验当前 env。', check: '对比 snapshot.cwd 与当前绝对 cwd，并检查恢复字段白名单。', fix: '跨目录直接报错；只恢复 messages 与 usageTotals，授权记忆和未知字段不进入运行时。' },
    ],
    recap: { gainedCapability: '对话历史与累计 token 账本以追加式 JSONL 快照跨进程恢复；半写尾行可回退上一份，跨目录与脏数据被明确拒绝。', unresolvedBoundary: '文件与命令副作用不会随快照回滚；长任务的计划和模式仍未作为独立可保存状态外化。', nextChapterId: '14-todo', nextTitle: 'Chapter 14 · 计划外化：Todo、Plan mode 与 draft' },
  },
  '14-todo': {
    mission: {
      chapterId: '14-todo',
      outcome: '用单轮 SessionDraft 外化 Todo 与 Plan mode，让用户先审方案并在 settle 后原子保存',
      prerequisites: ['Chapter 08 的工具 prepare 管线', 'Chapter 11 的稳定工具前缀', 'Chapter 13 的 Session 快照'],
      buildState: 'DRAFT · REVIEW · COMMIT',
    },
    acceptance: [
      { id: 'chapter-14-todo-validation', kind: 'behavior', statement: 'todo_write 校验完整列表、合法状态与唯一 in_progress。', successCriteria: '非法列表在副作用前被拒绝；tool_result 回显完整当前列表，而不是只回一句成功。' },
      { id: 'chapter-14-draft-isolation', kind: 'behavior', statement: '工具执行只修改本轮 draft，运行失败或取消不会提前污染 SessionState。', successCriteria: 'result.messages、draft.todos、draft.planMode 与 usageDelta 一起结算，append + fsync 成功后才替换 current。' },
      { id: 'chapter-14-plan-permission', kind: 'behavior', statement: 'Plan mode 先审方案，切换后仍按原权限管线执行。', successCriteria: '规划阶段阻止写入与危险命令；确认计划不等于永久放行后续工具。' },
      { id: 'chapter-14-cache-stable', kind: 'reflection', statement: '能解释为什么切换 Todo / Plan 不需要更换稳定工具表。', successCriteria: '模式通过 draft、hook 与动态上下文实现，不重排 tools + system 稳定前缀。' },
    ],
    troubleshooting: [
      { id: 'chapter-14-draft-leak', symptom: '运行被取消，但 Todo 或 Plan mode 已写入当前会话', cause: 'execute 直接修改 current SessionState，或保存之前就替换内存。', check: '对比 draft、current 和 JSONL 追加时点，注入取消与写盘失败。', fix: '所有变更先留在本轮 draft；append + fsync 成功后一次性提交 current。' },
      { id: 'chapter-14-plan-bypass', symptom: '确认方案后，危险工具不再询问或规划模式仍能写文件', cause: '把 confirmPlan 当成全局授权，或模式 hook 绕过 beforeToolCall。', check: '分别记录 Plan hook、approval hook 和 execute 的顺序与决定。', fix: 'Plan mode 只决定当前阶段能否修改；真实副作用仍逐项经过 prepare 与原权限管线。' },
    ],
    recap: { gainedCapability: '长任务计划与模式通过单轮 SessionDraft 承载并在结算后原子落盘；用户可先审方案再放开写入，切换模式不破坏缓存前缀。', unresolvedBoundary: '所有调查仍挤在主上下文里，规划也不能验证子任务报告的证据；需要隔离的子 agent 与可靠委托。', nextChapterId: '15-subagents', nextTitle: 'Chapter 15 · 上下文隔离：最小只读子 agent' },
  },
  '15-subagents': {
    mission: {
      chapterId: '15-subagents',
      outcome: '复用同一个 runAgent 创建 fresh-history、只读、有轮数与失败出口的仓库调查子 agent',
      prerequisites: ['Chapter 05 的依赖注入', 'Chapter 09 的共享取消信号', 'Chapter 14 的父会话计划状态'],
      buildState: 'FRESH CONTEXT · READ-ONLY TASK',
    },
    acceptance: [
      { id: 'chapter-15-fresh-history', kind: 'behavior', statement: 'Task 子 agent 从独立 prompt 和空白 messages 开始。', successCriteria: '父历史不隐式复制给 child；child 的搜索噪声不进入父 messages，只返回一条有界 tool_result。' },
      { id: 'chapter-15-read-only', kind: 'behavior', statement: '子 agent 工具表只包含 Read / Grep 等只读能力。', successCriteria: '通过允许列表从组装时排除写工具，而不是执行后按名称黑名单拦截。' },
      { id: 'chapter-15-shared-abort', kind: 'behavior', statement: '父 signal、maxTurns 和 no_progress 共同限制子运行。', successCriteria: '父取消会传到 child；重复相同失败工具调用有确定性出口，不依赖无人盯屏时自行停止。' },
      { id: 'chapter-15-read-only-risk', kind: 'reflection', statement: '能解释只读上下文隔离不等于绝对安全。', successCriteria: 'child 仍可能读取敏感文件或受仓库提示词注入影响；没有 compaction 与写能力也不消除这些风险。' },
    ],
    troubleshooting: [
      { id: 'chapter-15-context-leak', symptom: '父会话仍被子 agent 的大量搜索输出塞满', cause: 'child 共享父 messages，或把完整 child transcript 当 tool_result 返回。', check: '比较 child 初始 messages、父历史长度和最终 tool_result 大小。', fix: '使用 fresh messages；父层只接收最终报告与必要诊断，原始搜索噪声留在 child 生命周期内。' },
      { id: 'chapter-15-repeat-failure', symptom: '子 agent 反复调用同一个失败工具直到耗尽轮数', cause: '没有重复失败检测，或 guard 误把正常不同参数调用当成重复。', check: '记录工具名、规范化输入、连续失败次数与 runReason。', fix: '启用确定性的 no_progress / repeat guard；保留 maxTurns 作为独立上界，并区分取消和权限拒绝。' },
    ],
    recap: { gainedCapability: '同一个 runAgent 换上空白历史与只读工具表即可成为隔离调查子 agent，海量搜索噪声不再挤占主会话窗口。', unresolvedBoundary: '子报告仍可能空泛或编造 file:line，嵌套 token 与失败语义也未完整上卷；下一章给委托加证据和账本。', nextChapterId: '16-delegation', nextTitle: 'Chapter 16 · 可靠委托：证据、账本与失败语义' },
  },
  '16-delegation': {
    mission: {
      chapterId: '16-delegation',
      outcome: '只签收带可复查证据的子 agent 报告，并让配额、取消、输出和嵌套用量都有明确边界',
      prerequisites: ['Chapter 15 的只读 Task', 'Chapter 10 的用量与输出治理', 'Chapter 13 的会话账本'],
      buildState: 'EVIDENCE · BUDGET · ROLLUP',
    },
    acceptance: [
      { id: 'chapter-16-evidence-gate', kind: 'behavior', statement: '空报告或缺少 file:line / command output 的 child 结果不会被签收。', successCriteria: 'done 也要检查非空与证据；失败返回 error ToolResult，父 agent 可独立 Read / Grep 复查。' },
      { id: 'chapter-16-task-budget', kind: 'behavior', statement: '每次父运行有独立 Task 配额，超额不会启动新 child。', successCriteria: '已启动两个 child 后在调用模型前返回错误；配额不意外跨 run 共享或被嵌套重置绕过。' },
      { id: 'chapter-16-failure-semantics', kind: 'behavior', statement: 'aborted、failed、max_turns、no_progress 与无证据 done 分别形成明确结果。', successCriteria: '取消沿同一 signal settle；其他失败不伪装成成功文本，父 loop 能收到可理解的错误。' },
      { id: 'chapter-16-usage-rollup', kind: 'behavior', statement: 'child usageDelta 向父 run 上卷一次，Session 再合并一次。', successCriteria: '嵌套调用的所有已结算 token 不丢失也不重复；取消和失败仍带回已发生的用量。' },
    ],
    troubleshooting: [
      { id: 'chapter-16-fabricated-evidence', symptom: '子 agent 给出流畅但不存在的位置或结论', cause: '父层只看 done 和最终文本，没有证据门槛与独立复查。', check: '提取 file:line 与命令输出引用，使用父层 Read / Grep 对账。', fix: '无证据时返回 error ToolResult；即使格式合格也要抽查原始文件，不把文本自信当事实。' },
      { id: 'chapter-16-double-usage', symptom: '子任务成本在父 run 或 Session 中重复计算', cause: 'child、ToolResult、parent RunResult 和 Session 多层都独立合并同一份 usageDelta。', check: '逐层跟踪同一 child usageDelta 的所有权与合并点。', fix: 'child 把用量附在 ToolResult，parent run 统一上卷一次；Session 只 merge parent 总额一次。' },
    ],
    recap: { gainedCapability: '子 agent 委托具备证据签收、每 run 配额、明确失败语义和一次性嵌套用量上卷，父 agent 能独立复查后再行动。', unresolvedBoundary: '内置工具之外的行为仍需要修改代码；可信行为规范与外部工具协议还没有按需接入同一 runtime。', nextChapterId: '17-skills', nextTitle: 'Chapter 17 · Skills：按需加载行为' },
  },
}
