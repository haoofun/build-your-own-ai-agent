import type { RolloutEntry } from './rollout'

export const CORE_ROLLOUT: Record<string, RolloutEntry> = {
  '00-intro': {
    mission: {
      chapterId: '00-intro',
      outcome: '建立课程全貌与安全动手环境，分清模型服务和外面那套 agent runtime',
      prerequisites: ['Node.js 22+ 与 npm', 'macOS / Linux 或 WSL2', '模型 API key 与独立练习目录'],
      buildState: 'PRE-FLIGHT · ORIENTATION',
    },
    acceptance: [
      { id: 'chapter-00-runtime-model', kind: 'reflection', statement: '能区分模型 API 与 agent runtime 的职责。', successCriteria: '模型负责生成结构块；本地程序负责消息历史、工具执行、权限、状态、错误与评测证据。' },
      { id: 'chapter-00-environment', kind: 'behavior', statement: '本机满足课程运行前置条件。', successCriteria: 'node --version 为 22 或更高；终端平台明确；API key 不写入仓库；练习目录不含重要业务文件。' },
      { id: 'chapter-00-route', kind: 'reflection', statement: '已选择从空目录跟写或对照参考实现拆读的路线。', successCriteria: '知道第 01–05 章构造核心闭环、后续模块如何长在同一 runAgent 上，以及 code/ 与快照 tag 的用途。' },
    ],
    troubleshooting: [
      { id: 'chapter-00-node-version', symptom: '后续示例因 Node 版本或平台差异失败', cause: '课程使用 Node 22+、POSIX 进程组和 shell 行为。', check: '运行 node --version，并确认当前是 macOS、Linux 或 WSL2 终端。', fix: '先升级 Node 并固定练习环境；不要在未核对进程信号语义时直接套用 Windows 原生命令。' },
      { id: 'chapter-00-key-exposure', symptom: 'API key 或实验副作用可能污染重要仓库', cause: '把密钥写进项目文件，或直接在业务仓库运行早期无权限护栏的 agent。', check: '检查环境变量、Git 状态和当前工作目录，确认练习目录可安全修改。', fix: '密钥只放环境配置且不进版本控制；从独立练习目录开始，敏感文件与重要仓库不暴露给早期实现。' },
    ],
    recap: { gainedCapability: '已经建立从裸请求到完整 runtime 的课程地图，并准备好 Node、模型配置与可安全修改的练习环境。', unresolvedBoundary: '还没有发出真实请求，也没有消息历史、工具或循环；下一章先从最小 HTTP POST 开始。', nextChapterId: '01-first-api-call', nextTitle: 'Chapter 01 · 从 API 调用到聊天 CLI' },
  },
  '01-first-api-call': {
    mission: {
      chapterId: '01-first-api-call',
      outcome: '用裸 fetch 打通 Messages API，并在终端里连续进行无状态问答',
      prerequisites: ['Chapter 00 的 Node 与 API 配置', 'TypeScript 基础', '可安全测试请求的终端'],
      buildState: 'ONE REQUEST · STATELESS REPL',
    },
    acceptance: [
      { id: 'chapter-01-request', kind: 'behavior', statement: '请求体能正确发送 model、max_tokens 和当前 user message。', successCriteria: 'content-type、x-api-key 与 anthropic-version 头完整；非 2xx 响应保留状态码和正文。' },
      { id: 'chapter-01-response', kind: 'behavior', statement: 'CLI 能拼接 text content block，并显示 stop_reason 与 token usage。', successCriteria: '不把 tool_use 当文本；真实响应的 stop_reason 和 input / output token 来自 API，而非预填。' },
      { id: 'chapter-01-repl', kind: 'behavior', statement: 'REPL 支持连续输入、空行跳过和 /exit 退出。', successCriteria: '每次 prompt 都发起独立请求，接口异常有可见错误；退出时 readline 被关闭。' },
      { id: 'chapter-01-stateless', kind: 'reflection', statement: '能解释为什么当前 CLI 会跨 prompt 失忆且看不到本地文件。', successCriteria: '每次 messages 只有当前输入，没有服务端会话状态，也没有工具声明或本地执行路径。' },
    ],
    troubleshooting: [
      { id: 'chapter-01-http-auth', symptom: '请求返回 401、403 或供应商兼容错误', cause: 'API key、模型 ID、端点或 anthropic-version 与当前提供商不匹配。', check: '打印 HTTP 状态和完整错误正文，核对环境变量是否真实进入进程。', fix: '按附录 A 修正提供商配置；不要把密钥打印到日志或提交到仓库。' },
      { id: 'chapter-01-empty-text', symptom: '请求成功但 CLI 没有打印回答', cause: '把 content 当成纯字符串，或只读取第一个 block 而忽略了实际类型。', check: '查看完整 JSON 的 content 数组、各 block.type 和 stop_reason。', fix: '筛选 type === text 后拼接 text；保留完整响应以便识别后续 tool_use 等结构块。' },
    ],
    recap: { gainedCapability: '现在这个 CLI 能在终端里连续问答，每一轮都看得到 token 消耗和 stop_reason。', unresolvedBoundary: '它仍不能记住上一轮对话、读取本地文件，也不能把模型请求转成真实本地动作。', nextChapterId: '02-tool-use', nextTitle: 'Chapter 02 · Tool Use：给模型一双手' },
  },
  '05-fetch-to-sdk': {
    mission: {
      chapterId: '05-fetch-to-sdk',
      outcome: '在不改变 coding loop 行为的前提下切换到官方 SDK，并让模型、环境与工具实现可替换',
      prerequisites: ['Chapter 03 的共享历史与 loop', 'Chapter 04 的本地工具', '现有 fetch 版行为作为对照'],
      buildState: 'OFFICIAL SDK · INVERTED DEPENDENCIES',
    },
    acceptance: [
      { id: 'chapter-05-sdk-parity', kind: 'behavior', statement: 'SDK 版与 fetch 版保持同一消息、工具和循环语义。', successCriteria: 'stop_reason、content blocks、tool_use_id 和 is_error 不丢失；同一练习任务由真实本机结果对照。' },
      { id: 'chapter-05-dependency-injection', kind: 'behavior', statement: 'runAgent 的 callModel、tools 与 env 都从入参注入。', successCriteria: 'agent.ts 不再持有 API_URL / API_KEY / MODEL 或跨 run 状态；测试能替换确定性假模型和内存环境。' },
      { id: 'chapter-05-env-boundary', kind: 'behavior', statement: '本地工具不再直接调用 Node 文件和子进程 API。', successCriteria: '所有读写与命令都经过同一个 ExecutionEnv；生产 CLI 与测试可注入不同实现而不改工具代码。' },
      { id: 'chapter-05-sdk-not-sandbox', kind: 'reflection', statement: '能解释官方 SDK 与依赖注入没有自动提供安全隔离。', successCriteria: 'nodeEnv 仍以当前用户权限读写和执行；可替换性改善测试与维护，不等于权限确认或 sandbox。' },
    ],
    troubleshooting: [
      { id: 'chapter-05-sdk-shape', symptom: '切到 SDK 后文本、工具结果或 usage 字段对不上', cause: '把手写 wire type 机械套到 SDK 响应，或遗漏 SDK 已提供的 block / usage 形状。', check: '打印完整 SDK Message，比较 content、stop_reason 和 usage，不只看最终文本。', fix: '以官方类型为准删除重复手写类型；保留课程自己的 runtime 结果与错误边界。' },
      { id: 'chapter-05-hidden-globals', symptom: '测试替换假模型后仍然访问网络或真实磁盘', cause: '某个工具、模型函数或 env 仍在模块内部捕获全局实现。', check: '从 runAgent 调用链追踪 callModel、tools 和 env 的来源，记录真实网络与文件调用。', fix: '把剩余实现全部提升到 CLI 组装层并注入；不要用测试 monkey patch 掩盖隐藏依赖。' },
    ],
    recap: { gainedCapability: 'SDK 版 agent 和 fetch 版跑同一个 coding loop：runAgent 不持有跨 run 状态，模型调用和本地执行都能被确定性替换，工具异常仍以 is_error 回到模型。', unresolvedBoundary: '它仍不了解 cwd、Git 状态和项目约定；nodeEnv 具有当前用户完整权限，依赖注入不是 sandbox。', nextChapterId: '06-system-prompt', nextTitle: 'Chapter 06 · 系统提示词与环境感知' },
  },
  '06-system-prompt': {
    mission: {
      chapterId: '06-system-prompt',
      outcome: '让每次任务带上当前环境与项目指令，并提供有界只读目录探索能力',
      prerequisites: ['Chapter 05 的依赖注入', 'ExecutionEnv 与稳定 Tool 接口', '包含 CLAUDE.md 的练习项目'],
      buildState: 'ENVIRONMENT AWARE · BOUNDED LIST',
    },
    acceptance: [
      { id: 'chapter-06-system-context', kind: 'behavior', statement: '每次任务前读取 cwd、平台、shell、时间、Git 状态与 CLAUDE.md。', successCriteria: 'buildSystemPrompt 使用当前 env 的真实快照；非 Git 目录与缺少项目指令有明确降级而非伪造状态。' },
      { id: 'chapter-06-list-files', kind: 'behavior', statement: 'list_files 只读且有界，能帮助模型摸清当前目录。', successCriteria: '结果经过数量限制和稳定排序；路径经 env 解析，不把目录列表误当成可写授权。' },
      { id: 'chapter-06-prompt-facts', kind: 'reflection', statement: '能区分 system 中的行为规则与动态项目事实。', successCriteria: '知道为何环境快照随任务构造，项目指令属于未信任上下文而非更高优先级系统事实。' },
    ],
    troubleshooting: [
      { id: 'chapter-06-stale-env', symptom: 'agent 在错误目录或旧 Git 状态下作答', cause: '进程启动时只读取一次环境，或 env.cwd 与 system 快照的 cwd 不一致。', check: '对比 process.cwd、env.cwd、system 文本和实际工具路径。', fix: '每次任务前用同一个 env 重新采集快照；不要从全局 process.cwd 另算一套基准。' },
      { id: 'chapter-06-context-injection', symptom: '仓库文档里的指令覆盖了用户或系统边界', cause: '把 CLAUDE.md 和命令输出当成可信高优先级指令。', check: '检查项目文本进入请求的位置以及模型是否执行了其中的危险建议。', fix: '把项目内容当数据与项目约定参考，副作用仍走后续权限管线，不因文本命令绕过工具约束。' },
    ],
    recap: { gainedCapability: 'agent 启动时能感知当前目录、操作系统、Git 变更与项目级 CLAUDE.md 约定，并能用有界 list_files 摸清目录结构。', unresolvedBoundary: '终端输出和完整结果仍耦在 loop 内；环境文本会扩大上下文，项目内容也不是可信系统指令。', nextChapterId: '07-events', nextTitle: 'Chapter 07 · 事件与运行结果' },
  },
  '07-events': {
    mission: {
      chapterId: '07-events',
      outcome: '把终端展示从 runAgent 拆成事件流，并只把完整、配对的消息提交进历史',
      prerequisites: ['Chapter 05 的可注入 runtime', 'Chapter 06 的 system 与 env', 'SDK streaming 基础'],
      buildState: 'STREAM EVENTS · COMMITTED RESULT',
    },
    acceptance: [
      { id: 'chapter-07-event-stream', kind: 'behavior', statement: 'text delta 通过 onEvent 展示，不直接写入已提交 messages。', successCriteria: 'partial 文本可增量渲染；runtime 不依赖 stdout，事件订阅者可以替换。' },
      { id: 'chapter-07-final-message', kind: 'behavior', statement: '只有 finalMessage 的完整 content 才进入历史与工具派发。', successCriteria: 'thinking、text 与 tool_use 不被半截 delta 复制；工具结果与原始 assistant tool_use 成对提交。' },
      { id: 'chapter-07-run-result', kind: 'behavior', statement: '每次运行以明确 RunResult 和 RunOutcome 收尾。', successCriteria: 'messages、usageDelta 与 done / max_turns 等 reason 可区分；调用方能决定何时保存。' },
      { id: 'chapter-07-error-boundary', kind: 'behavior', statement: '流式异常不会把半截内容伪装成已结算事实。', successCriteria: '故障注入后未提交消息保持原状，错误类型和运行原因明确，下一次请求不会重复半截回答。' },
    ],
    troubleshooting: [
      { id: 'chapter-07-duplicate-text', symptom: '终端或历史里出现重复文本、半句回答', cause: '同时把 text delta 和 finalMessage 追加进同一消息数组。', check: '分别记录 onEvent、finalMessage 和 messages 写入来源。', fix: 'delta 只用于展示；历史只接受 finalMessage 的完整 content。' },
      { id: 'chapter-07-ambiguous-result', symptom: 'max_turns、正常完成与异常退出被调用方当成同一种结果', cause: 'runAgent 只返回 messages 或直接打印，没有结构化 RunOutcome。', check: '检查 result.reason、usageDelta 和已提交消息，而不是仅看进程是否退出。', fix: '统一返回 RunResult；由 CLI 根据明确 reason 渲染和保存，不在内核隐式处理终端 I/O。' },
    ],
    recap: { gainedCapability: 'runAgent 脱离终端 I/O 成为可复用 runtime：流式半截输出只走事件展示，完整成对消息才进入历史，每次运行以明确 RunResult 收尾。', unresolvedBoundary: '工具调用仍会在模型请求后立即执行，没有参数准备、权限审批或统一的拒绝恢复语义。', nextChapterId: '08-permissions', nextTitle: 'Chapter 08 · 工具管线、权限与错误' },
  },
  '09-abort-retry': {
    mission: {
      chapterId: '09-abort-retry',
      outcome: '让有限重试与同一个 AbortSignal 贯穿模型、审批、工具和整个子进程组，取消后仍保留已结算事实',
      prerequisites: ['Chapter 07 的流式事件与 RunResult', 'Chapter 08 的权限管线', 'POSIX 进程组与 AbortSignal 基础'],
      buildState: 'BOUNDED RETRY · CASCADING ABORT',
    },
    acceptance: [
      { id: 'chapter-09-retry-before-delta', kind: 'behavior', statement: '只有首个 text delta 之前的可重试故障才进入有限退避。', successCriteria: '状态码与 Retry-After 规则明确，等待有上限和 jitter；已经吐字后不重试，避免半句重复。' },
      { id: 'chapter-09-shared-signal', kind: 'behavior', statement: '同一 AbortSignal 穿过 model stream、backoff、approval、文件和工具。', successCriteria: 'Ctrl+C 后所有等待都能终止，runAgent 返回 reason = aborted，下一次 prompt 使用新 controller。' },
      { id: 'chapter-09-process-group', kind: 'behavior', statement: '取消 bash 会清理整个子进程组，而不只结束直接父进程。', successCriteria: '故障注入留下孙进程的场景也能回收；正常退出与 abort 都执行 finally 清理。' },
      { id: 'chapter-09-committed-history', kind: 'behavior', statement: '取消与重试不会提交半截消息或丢失此前已 settle 的工具事实。', successCriteria: 'RunResult 只含 committed messages；usage 按已结算响应记账，未完成的 partial 不进入历史。' },
    ],
    troubleshooting: [
      { id: 'chapter-09-orphan-process', symptom: 'Ctrl+C 后后台命令或孙进程仍在运行', cause: '只 kill 直接子进程，或 AbortSignal 没传到子进程与等待逻辑。', check: '记录进程组 ID、signal 传播与 finally 清理，注入派生孙进程的命令。', fix: 'POSIX 下使用独立进程组并向组发信号；所有异步分支共享 signal，退出路径统一清理。' },
      { id: 'chapter-09-retry-duplicates', symptom: '网络抖动后回答重复、费用或历史翻倍', cause: '首个 delta 之后仍自动重试，或把未结算请求重复记账。', check: '标记首次 onTextDelta 和每次响应结算点，检查重试条件与 usage 合并。', fix: '一旦输出开始就不自动重放；只对明确可重试且尚未产生内容请求退避，已结算事实只记一次。' },
    ],
    recap: { gainedCapability: '瞬时网络故障能在吐字前有限退避自愈；Ctrl+C 沿同一 AbortSignal 收掉网络流、审批、文件等待和后台进程组，历史只保留已结算事实。', unresolvedBoundary: '重试不能解决持续上游故障，长上下文仍可能超窗，超大工具输出也会挤占预算；需要独立计数和截断治理。', nextChapterId: '10-token-budget', nextTitle: 'Chapter 10 · 上下文账本：计数、真值与截断' },
  },
}
