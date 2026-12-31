import type { RolloutEntry } from './rollout'

export const DELIVERY_ROLLOUT: Record<string, RolloutEntry> = {
  '17-skills': {
    mission: {
      chapterId: '17-skills',
      outcome: '让用户显式加载可信 Skill，并作为可缓存会话消息保存，而不修改核心 loop 或稳定工具前缀',
      prerequisites: ['Chapter 11 的缓存前缀', 'Chapter 13 的 SessionState', 'Chapter 16 的工具与权限边界'],
      buildState: 'EXPLICIT LOAD · CACHED BEHAVIOR',
    },
    acceptance: [
      { id: 'chapter-17-explicit-load', kind: 'behavior', statement: '/skill <path> 通过当前 env 显式读取并校验可信文件。', successCriteria: '非空、大小与重复正文有检查；路径来自用户命令，不由模型静默加载任意文件。' },
      { id: 'chapter-17-session-commit', kind: 'behavior', statement: '加载成功后保存新的 SessionState，再替换 current。', successCriteria: '先构造 next 并立即追加当前形状 JSONL 快照；保存失败不会污染现有会话。' },
      { id: 'chapter-17-cache-continuity', kind: 'behavior', statement: 'Skill 以一次性 loaded-skill 消息进入历史，不改 system 或工具表。', successCriteria: '未加载会话不包含该 Skill；中途加载保留既有消息真前缀，后续原样进入 runAgent。' },
      { id: 'chapter-17-trust-boundary', kind: 'reflection', statement: '能解释 Skill 边界标签不是安全转义。', successCriteria: '正文仍能影响模型行为；只加载用户信任的来源，副作用仍受权限管线约束。' },
    ],
    troubleshooting: [
      { id: 'chapter-17-skill-cache-loss', symptom: '加载 Skill 后整段历史缓存突然失效', cause: '把 Skill 拼进 stable system、工具定义或改写既有消息。', check: '逐字比较加载前后的 tools、system 和已有 messages 前缀。', fix: '将 Skill 作为新消息追加在现有历史尾部；不要回写旧 system 或重排工具。' },
      { id: 'chapter-17-untrusted-skill', symptom: 'Skill 文本诱导模型执行危险或无关操作', cause: '把行为文本当成可信系统指令，忽略 prompt injection 与权限边界。', check: '审查 Skill 来源、完整正文和模型随后提出的工具调用。', fix: '只显式加载可信文件；边界标签仅用于结构识别，所有副作用仍需正常审批。' },
    ],
    recap: { gainedCapability: '用户可用 /skill 将可信行为规范冻结进当前会话；未加载会话不受污染，中途加载也不冲掉既有 Prompt Cache 前缀。', unresolvedBoundary: 'Skill 只是行为文本，不能提供新的本地工具；外部进程、JSON-RPC 和协议生命周期需要独立的 MCP client。', nextChapterId: '18-mcp-protocol', nextTitle: 'Chapter 18 · 手写 MCP Client：传输、版本与进程' },
  },
  '18-mcp-protocol': {
    mission: {
      chapterId: '18-mcp-protocol',
      outcome: '不接 agent 跑通 stdio JSON-RPC 的版本协商、分页、调用、超时取消与三段关闭',
      prerequisites: ['Node child_process 与 readline', 'JSON-RPC 消息基础', 'Chapter 09 的超时与进程清理'],
      buildState: 'STDIO · JSON-RPC · LIFECYCLE',
    },
    acceptance: [
      { id: 'chapter-18-line-transport', kind: 'behavior', statement: 'stdout 按行解析 JSON，并按 response.id 对应 pending request。', successCriteria: 'stderr 只走诊断，不混入协议；非法 JSON、未知 id 与多条消息不会错配。' },
      { id: 'chapter-18-initialize', kind: 'behavior', statement: 'initialize 协商受支持版本并完成 initialized notification。', successCriteria: '只接受本章列出的协议版本与能力；初始化前不调用工具，通知不带 response 期待。' },
      { id: 'chapter-18-pagination-call', kind: 'behavior', statement: 'tools/list 处理 cursor 直到结束，tools/call 区分协议与工具错误。', successCriteria: 'nextCursor 缺失才停止；每页去重与错误有定义，调用结果不丢失结构化 details。' },
      { id: 'chapter-18-close', kind: 'behavior', statement: '超时、取消和正常退出都执行 stdin close → SIGTERM → SIGKILL 清理。', successCriteria: '每段等待有界；已经退出不重复发信号；pending request 全部 settle，不留孤儿进程。' },
    ],
    troubleshooting: [
      { id: 'chapter-18-stdio-corruption', symptom: 'JSON 解析随机失败或响应与请求错配', cause: '把 stdout 当完整 JSON 流、按 chunk 而非行解析，或 server 把日志写进 stdout。', check: '记录原始行、response.id 和 pending map，将 stderr 与 stdout 分开查看。', fix: '使用逐行 readline；stdout 只传 JSON-RPC，日志转 stderr；未知或重复 id 明确处理。' },
      { id: 'chapter-18-hung-server', symptom: 'server 启动、请求或退出永久挂住', cause: '请求没有超时与取消，关闭只等待自然退出，pending Promise 没有 settle。', check: '为 initialize、list、call 和 close 分别记录计时器、signal 与子进程状态。', fix: '所有请求有界并可取消；关闭按 stdin、SIGTERM、SIGKILL 三段推进，最终拒绝或结束所有 pending。' },
    ],
    recap: { gainedCapability: '不借助 MCP SDK 即可打通 stdio 逐行 JSON-RPC、版本能力协商、游标分页、双层错误分类与三段式进程清理。', unresolvedBoundary: 'legacy vertical slice 尚未接入 agent Tool Map；命名冲突、审批、缓存、输出治理和多服务故障隔离仍未处理。', nextChapterId: '19-mcp-integration', nextTitle: 'Chapter 19 · MCP 接入 Runtime：命名、成本与失败隔离' },
  },
  '19-mcp-integration': {
    mission: {
      chapterId: '19-mcp-integration',
      outcome: '用官方 MCP SDK v2 原子接入真实外部工具，同时保留权限、取消、缓存和单服务故障隔离',
      prerequisites: ['Chapter 18 的 MCP 协议与生命周期', 'Chapter 08 的 Tool 管线', 'Chapter 10 的输出与成本治理'],
      buildState: 'ATOMIC REGISTRY · ISOLATED SERVERS',
    },
    acceptance: [
      { id: 'chapter-19-atomic-tools', kind: 'behavior', statement: '单个 server 的工具在临时 Map 完整转换后才整批 commit。', successCriteria: '别名唯一、名称和 schema 合法且无冲突；任一步失败关闭该 server、warning 并继续其他服务。' },
      { id: 'chapter-19-runtime-parity', kind: 'behavior', statement: 'MCP 工具与本地工具走同一 prepare、审批、execute 和 afterToolCall 管线。', successCriteria: 'runAgent 无 MCP 特判；approval 绑定原始别名与工具名，输出截断和错误结构一致。' },
      { id: 'chapter-19-result-types', kind: 'behavior', statement: 'isError、SDK / ProtocolError 和非文本 block 被分别保留。', successCriteria: '模型收到有界文本与占位说明，终端可查看原始 block；typed details 不被字符串化吞掉。' },
      { id: 'chapter-19-lifecycle', kind: 'behavior', statement: 'callTool 使用 timeout 与共享 signal，CLI finally 关闭所有已连接 client。', successCriteria: '单服务失败不拖死主进程；取消传播，启动失败和已连接服务都能清理。' },
    ],
    troubleshooting: [
      { id: 'chapter-19-partial-registration', symptom: '某 server 只注册了一半工具，或名称冲突覆盖本地工具', cause: '逐工具直接写共享 Map，没有整批校验与原子提交。', check: '比较 tools/list 全部分页、转换结果、冲突项与最终 Map。', fix: '先在临时 Map 收齐并验证全部工具；全部通过再一次 commit，失败则关闭该 server 并保留其他服务。' },
      { id: 'chapter-19-external-failure', symptom: '一个 MCP 服务异常导致整轮 agent 或 CLI 无法退出', cause: '连接、调用和关闭缺少隔离、超时或 finally。', check: '分别记录 server connect、callTool、abort 和 close 状态。', fix: '启动失败降级为 warning；调用走统一 ToolResult 错误；共享 signal 与 timeout，最后在 CLI finally 关闭全部 client。' },
    ],
    recap: { gainedCapability: '外部 stdio MCP 服务能以原子批次安全并入 Tool Map，内核循环零特判，审批、取消、大结果截断与单服务故障隔离形成闭环。', unresolvedBoundary: 'runtime 已能扩展，但终端渲染、纯文本降级和审批 UI 仍需要与内核进一步解耦，才能稳定嵌入不同输出环境。', nextChapterId: '20-terminal-ui', nextTitle: 'Chapter 20 · 终端体验：渲染层与 runtime 解耦' },
  },
  '20-terminal-ui': {
    mission: {
      chapterId: '20-terminal-ui',
      outcome: '让同一事件流同时服务 TTY 与纯文本输出，UI 失败可降级但绝不改变权限和运行事实',
      prerequisites: ['Chapter 07 的 onEvent', 'Chapter 08 的审批管线', 'Chapter 19 的完整工具与事件类型'],
      buildState: 'TTY · PLAIN · FAIL SAFE',
    },
    acceptance: [
      { id: 'chapter-20-renderer-fallback', kind: 'behavior', statement: 'TTY 使用增量 Markdown，非 TTY 输出稳定纯文本，renderer 异常可永久降级。', successCriteria: '降级记录诊断，不重复输出半截富文本；后续事件继续以 plain renderer 处理。' },
      { id: 'chapter-20-clean-pipeline', kind: 'behavior', statement: '管道日志逐行确定且无未清洗控制符。', successCriteria: 'spinner、颜色和光标控制不进入非 TTY；外部文本经过终端注入清洗，stdout / stderr 职责明确。' },
      { id: 'chapter-20-approval-fail-closed', kind: 'behavior', statement: 'stdin 非 TTY、读取失败或 Abort 不会意外放行危险工具。', successCriteria: 'TTY 从 stdin 读取、提示写 stderr；非交互使用显式 policy；UI 错误只能 deny 或 aborted。' },
      { id: 'chapter-20-runtime-independence', kind: 'reflection', statement: '能解释渲染替换不会影响 runAgent 的消息与工具事实。', successCriteria: 'runtime 只发结构化 onEvent；判分和消息提交不依赖 renderer 文本。' },
    ],
    troubleshooting: [
      { id: 'chapter-20-ansi-leak', symptom: '重定向日志包含 ANSI、spinner 重绘或重复半行', cause: '根据字符串而非 isTTY 选 renderer，或富渲染失败后继续混写。', check: '分别检查 stdout.isTTY、原始输出字节和 renderer 切换点。', fix: '非 TTY 固定纯文本；renderer 抛错后记录诊断并永久降级，清洗外部控制符。' },
      { id: 'chapter-20-ui-approval-bypass', symptom: '审批输入报错后工具仍然执行', cause: '把 UI catch 当成 continue，或在非交互环境默认允许。', check: '记录 beforeToolCall 的返回值和 prepared.execute 是否调用。', fix: '读取失败、Abort 与未知策略都 fail closed；非 TTY 必须显式选择策略，UI 降级不改变权限事实。' },
    ],
    recap: { gainedCapability: '交互外壳与 runtime 内核解耦：TTY 支持流式 Markdown、diff 与摘要，管道输出确定且零控制符，审批和 renderer 失败都安全降级。', unresolvedBoundary: '干净日志只能证明程序跑通，不能证明功能开关让 agent 更强；需要固定任务、确定性判分与可追溯归档。', nextChapterId: '21-eval-harness', nextTitle: 'Chapter 21 · 固定任务集与确定性判分' },
  },
  '22-experiments': {
    mission: {
      chapterId: '22-experiments',
      outcome: '用递增消融、配对随机顺序和分层区间报告功能效果，并冻结所有影响结论的证据身份',
      prerequisites: ['Chapter 21 的 runAttempt 与 oracle', '固定任务和 A/B/C 配置', '干净 worktree、预算与价格快照'],
      buildState: 'FREEZE · PAIR · COMPARE',
    },
    acceptance: [
      { id: 'chapter-22-incremental-ablation', kind: 'behavior', statement: 'A/B/C 除 compaction / Todo 递增开关外逐字等价。', successCriteria: '模型、采样、预算、工具与其他字段不变；修改任一非功能字段会在生成计划前失败。' },
      { id: 'chapter-22-frozen-identity', kind: 'behavior', statement: 'git、task、fixture、config 与 pricing hash 在执行前和每个 attempt 前重核。', successCriteria: '工作树必须干净；冻结后改一个 oracle 字符也在调用模型前失败；旧 plan / run 不覆盖。' },
      { id: 'chapter-22-paired-schedule', kind: 'behavior', statement: '固定 seed 同时打乱 paired block 顺序和块内 A/B/C 顺序。', successCriteria: '每个 repetition 的每个任务都包含完整 A/B/C；重复生成计划得到同一调度，降低缓存冷热顺序偏差。' },
      { id: 'chapter-22-report', kind: 'behavior', statement: '报告保留全量 attempt、分层区间、成本和 paired win / loss / tie。', successCriteria: 'CSV 行数为 attempts + header；infra / invalid / aborted 单列不删除；小样本不伪装成确定性结论。' },
      { id: 'chapter-22-reported-result', kind: 'reflection', statement: '能正确解释原章 18 次尝试摘要的范围。', successCriteria: 'A=6/6、B=C=4/6 只对应三项任务、各两次和刻意低压缩阈值；约 $1.06 不是普遍成本，正文未提供完整归档时不把它当本次迁移复跑。' },
    ],
    troubleshooting: [
      { id: 'chapter-22-plan-drift', symptom: '计划冻结后任务、配置或价格发生变化', cause: '只在 prepare 时计算 hash，执行阶段没有重核，或允许脏 worktree。', check: '对比 plan 中的 git / task / fixture / config / pricing hash 与当前文件。', fix: '开始时和每个 attempt 前重核；任何漂移在调用模型前停止，不覆盖旧计划继续跑。' },
      { id: 'chapter-22-misleading-winner', symptom: '单次或小样本结果被宣布为某功能普遍更好', cause: '忽略配对顺序、任务分层、置信区间、缓存冷热和异常状态。', check: '核查 repetitions、seed、stratum、Wilson 区间、成本桶与完整 attempts.csv。', fix: '按配对报表解释有限样本；保留失败与 infra 分类，必要时用相同任务和判分器增加独立重复。' },
    ],
    recap: { gainedCapability: '功能效果评估具备递增消融、配对随机顺序、分层区间统计和哈希账本，结论可回到每次 attempt 复核。', unresolvedBoundary: '三项任务各两次的实测摘要只覆盖刻意低阈值配置；正式发布前还需验证 tarball、陌生环境安装和在线链路。', nextChapterId: '23-release', nextTitle: 'Chapter 23 · 发布与诚实边界' },
  },
  '23-release': {
    mission: {
      chapterId: '23-release',
      outcome: '审计真实 tarball 并在断网干净容器中验证安装后的 runtime，再用独立在线冒烟检查真实协议链路',
      prerequisites: ['完整 reference CLI', 'Node 22+ 与 Docker', '在线验收所需的独立 API key 和 MCP 环境'],
      buildState: 'PACK · INSTALL · SMOKE',
    },
    acceptance: [
      { id: 'chapter-23-pack-audit', kind: 'behavior', statement: 'tarball 只包含白名单产物、必需入口和安全依赖。', successCriteria: 'dist 先清理再编译；bin / shebang 保留；.env、密钥、JSONL、测试夹具、source map 和意外文件均被脚本拒绝。' },
      { id: 'chapter-23-offline-smoke', kind: 'behavior', statement: '无密钥离线冒烟通过真实安装产物驱动 runAgent + read_file。', successCriteria: '脚本化 CallModel 只替代网络；工具组装、env、审批、截断、renderer 与 loop 走生产路径并输出 BYOAA_OFFLINE_SMOKE_OK。' },
      { id: 'chapter-23-container', kind: 'behavior', statement: '干净 Node 22 容器能在运行阶段 network=none 下完成安装产物冒烟。', successCriteria: '容器没有宿主仓库和 API key；缺失相对模块或错放 devDependencies 会真实失败，不能只用 --help 代替。' },
      { id: 'chapter-23-live-smoke', kind: 'behavior', statement: '独立在线验收覆盖 SDK、模型端点、流式解析、子 agent 与真实 MCP。', successCriteria: '使用临时工作区和明确预算并保存证据；单次在线冒烟不与第 22 章多轮功能效果实验混为一谈。' },
      { id: 'chapter-23-honest-boundary', kind: 'reflection', statement: '能说明交付完成仍不等于生产安全 sandbox。', successCriteria: '权限确认是交互层；工作区 realpath、敏感读取、操作系统隔离、并行写 worker 等仍需后续工程。' },
    ],
    troubleshooting: [
      { id: 'chapter-23-stale-dist', symptom: '本地源码已改，tarball 仍带旧模块或已删除文件', cause: '构建前没有清理 dist，或 pack 只依赖 files 字段而未审计实际清单。', check: '运行 npm pack --json --dry-run --ignore-scripts，核对文件、大小和必需入口。', fix: '每次构建先 rm dist，再用 check-pack 对真实文件表做硬断言；prepack 自动执行。' },
      { id: 'chapter-23-false-smoke', symptom: 'byoaa --help 成功，但安装后真实循环缺依赖或无法读取工具', cause: '只测试入口解析，或在线 API 成功掩盖了离线装配缺陷。', check: '在隔离目录和 network=none 容器运行 --offline-smoke，再单独跑在线 smoke。', fix: '离线路径使用真实生产 runtime 和假模型检查装配；在线路径独立验证协议，二者不可相互替代。' },
    ],
    recap: { gainedCapability: '源码编译、tarball 审计、断网容器离线冒烟与独立在线验收形成完整交付链，reference CLI 可在陌生本地环境安装运行。', unresolvedBoundary: '交互权限仍不是 OS sandbox；敏感路径收容、glob、并行可写 worktree agents 与公开 registry 发布仍是后续选择。', nextChapterId: 'outline', nextTitle: '回到 Build Map · 复习 Pre-flight + 6 Builds' },
  },
}
