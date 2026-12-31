export interface Chapter {
  n: string
  t: string
  m: string
  desc: string
}

export interface ChapterWithPart extends Chapter {
  part: string
  partTitle: string
  partId: PartId
  build: number | null
}

export type PartId = 'preflight' | 'core-loop' | 'control-system' | 'memory-system' | 'delegation' | 'open-interface' | 'final-inspection' | 'appendix'

export interface Part {
  id: PartId
  build: number | null
  part: string
  title: string
  sub?: string
  goal?: string
  exit?: string
  chapters: Chapter[]
}

// Course groups shared by the homepage, outline, and chapter navigation.
export const PARTS: Part[] = [
  {
    id: 'preflight',
    build: null,
    part: 'Pre-flight',
    title: '看见模型边界',
    sub: '从一次调用开始',
    goal: '打通终端输入到一次 HTTP 响应的最短路径，并亲手看见“模型调用还不是 agent”。',
    exit: '一个使用裸 fetch 的无状态聊天 CLI；连续追问时会失忆，读者能解释原因。',
    chapters: [
      { n: '00', t: '导言：把黑盒拆开', m: '了解课程路线，准备运行环境', desc: '课程路线、Node.js 环境和模型 API。' },
      { n: '01', t: '从 API 调用到聊天 CLI', m: '一个会失忆的聊天 CLI——连问"我叫什么"都答不出', desc: 'messages 与角色；打通一次干净的调用，再套一个无状态对话循环。' },
    ],
  },
  {
    id: 'core-loop',
    build: 1,
    part: 'Build 01',
    title: '核心闭环',
    sub: '从 fetch 到 SDK',
    goal: '完成模型调用工具、改变环境、读回结果并继续行动的最小 coding agent，再结束 fetch 的教学使命。',
    exit: 'SDK 版 agent 能 Read / Write / Edit / Grep / Bash，把失败测试修到通过；fetch 与 SDK 行为等价，runAgent 可复用。',
    chapters: [
      { n: '02', t: 'Tool Use：给模型一双手', m: '能查询指定时区时间的助手', desc: '工具即 JSON Schema 声明；tool call 的请求-响应协议；为什么说"模型只是输出了一段 JSON"。' },
      { n: '03', t: 'Agent Loop：循环直到完成', m: '记得住你上一句的代码问答 agent', desc: 'loop 的终止条件；messages 数组的增长方式；实现 read_file 工具。' },
      { n: '04', t: '本地工具：写、改、搜、跑', m: '找到真实 bug、修好并把测试跑到通过', desc: '加入 write_file、edit_file、grep 与 bash；闭合本地行动链，并把工具定义和执行收进同一个 Tool。' },
      { n: '05', t: '从 fetch 到官方 Message SDK', m: 'SDK 版行为等价，runAgent 边界可复用', desc: '用官方 SDK 跑同一份 transcript；结束手写 wire types，抽出模型调用与 ExecutionEnv 边界。' },
    ],
  },
  {
    id: 'control-system',
    build: 2,
    part: 'Build 02',
    title: '可控运行',
    goal: '让最小 agent 在真实项目中安全、可观察地执行，并在拒绝、故障或取消后保持可用。',
    exit: '理解项目环境、过程可见、危险操作受控、工具错误可恢复、网络瞬时错误可重试、Ctrl+C 无孤儿进程。',
    chapters: [
      { n: '06', t: '系统提示词与环境感知', m: '注入环境后答对“当前分支有什么未提交改动”', desc: 'system prompt 的分层设计；注入 cwd、git 状态、目录结构；CLAUDE.md 式的项目记忆文件。' },
      { n: '07', t: '事件与运行结果', m: '流式过程可见，partial 不污染 messages', desc: '最小事件集、SDK 流式 helper、RunResult，以及显示状态与已提交历史的边界。' },
      { n: '08', t: '工具管线、权限与错误', m: 'scope 与执行共享 cwd，拒绝后改用安全方案', desc: '结构化 ApprovalScope；ExecutionEnv 统一 cwd 与路径解析；拒绝和结构化工具错误编码回模型。' },
      { n: '09', t: '重试、取消与清理', m: '429 自动续上，Ctrl+C 后无孤儿进程', desc: '有限重试、Retry-After、AbortSignal 全链传播与 POSIX 进程组清理。' },
    ],
  },
  {
    id: 'memory-system',
    build: 3,
    part: 'Build 03',
    title: '长任务与 Session',
    goal: '管理持续膨胀的上下文和成本，让工作跨 prompt、跨进程延续。',
    exit: '能看见上下文真值与成本、截断大输出、验证 cache 命中、在合法切点上有损压缩，并用 JSONL 保存和恢复线性 Session。',
    chapters: [
      { n: '10', t: '上下文账本：计数、真值与截断', m: '成本报告与上下文水位可见；十万行输出不再撑爆窗口', desc: '分开「累计 usage 是账本」和「当前输入才是上下文真值」；Read 按行与字符双上限分页；afterToolCall 兜底大输出；为什么本地数不准 token。' },
      { n: '11', t: 'prompt caching：稳定前缀与差分上下文', m: '第二遍跑命中缓存、账单下降；改一个字符全片失效', desc: 'cache_control 断点落在 system 末尾；缓存按前缀匹配、易变信息放后面的真正理由；命中必须用返回字段验证。' },
      { n: '12', t: '上下文压缩：compaction', m: '低阈值触发压缩后仍答对开头埋下的 needle', desc: '手写客户端压缩：双参数防 thrash；切点在枚举阶段排除非法位置；原始任务逐字锚定；总结调用不带 tools。' },
      { n: '13', t: '线性 Session：完整快照、cwd 与损坏尾行恢复', m: '半写尾行可回退，非法记录与 cwd 错配不静默继续', desc: '完整 envelope 保存 cwd / savedAt；只容忍半写尾行，save-first 后提交模型上下文与 usageTotals。' },
    ],
  },
  {
    id: 'delegation',
    build: 4,
    part: 'Build 04',
    title: '计划与分工',
    goal: '让 agent 显式规划多步任务，并把调查工作交给隔离的只读子 agent。',
    exit: 'Todo 跨 prompt 保存进度；Task Tool 复用 runAgent，以新 messages 和只读工具集返回可复查证据。',
    chapters: [
      { n: '14', t: '计划外化：Todo、Plan mode 与 draft', m: 'Todo 与规划模式随 draft 保存，先审方案再执行', desc: 'Todo 与 planMode 绑定 SessionDraft；固定工具表与独立方案确认；当前快照完整校验，settle 后保存。' },
      { n: '15', t: '上下文隔离：最小只读子 agent', m: '主 agent 派只读 explorer 全库搜索，自己保持清爽', desc: 'Task Tool 复用同一个 runAgent；fresh messages、自足下行 prompt、Read/Grep 能力集、同一取消信号、独立 turn 预算与连续重复失败止损。' },
      { n: '16', t: '可靠委托：证据、账本与失败语义', m: '证据可复查，usageDelta 全额上卷，Ctrl+C 无残留', desc: 'TaskDetails 判别联合；每个 parent run 最多两个 child；有界报告、嵌套 usageDelta 和取消故障注入。' },
    ],
  },
  {
    id: 'open-interface',
    build: 5,
    part: 'Build 05',
    title: '开放扩展',
    goal: '沿行为文本和外部工具两条轴增加能力，同时保持核心 loop 不变。',
    exit: 'Skills 按需进入 system prompt；MCP 工具经过命名、权限和错误适配后进入同一个 Tool Map。',
    chapters: [
      { n: '17', t: 'Skills：按需加载行为', m: '快照 save-first；未加载 Skill 不占 token', desc: '当前快照加入 Skills；候选正文保存成功后才替换 Session，并与项目指令、Todo、Task 报告对齐可信度。' },
      { n: '18', t: '手写 MCP Client：传输、版本与进程', m: 'legacy stdio 握手、分页、调用和三段关闭全部跑通', desc: '先区分 MCP 供给侧与模型 tool use，再手写 JSON-RPC client，理解版本 / capabilities、两层错误、超时、Abort 与最小环境。' },
      { n: '19', t: 'MCP 接入 Runtime：命名、成本与失败隔离', m: '真实 stdio Tools 进入统一 Tool Map，坏 server 不拖垮 agent', desc: '用官方 SDK v2 原子注册并稳定排序；统一审批、错误、截断、零自动重试、成本量化和退出清理。' },
    ],
  },
  {
    id: 'final-inspection',
    build: 6,
    part: 'Build 06',
    title: '验证与交付',
    goal: '把开发者自用的 CLI 变成显示路径可靠、实验条件冻结、证据诚实且别人能安装复现的开源作品。',
    exit: '终端和管道输出、固定任务评测、npm 安装包与无密钥冒烟测试。',
    chapters: [
      { n: '20', t: '终端体验：渲染层与 runtime 解耦', m: '跨 cwd resume 显式确认；重定向后无 ANSI、可 diff', desc: 'renderer 只消费既有事件；stdout / stdin TTY 分离；/resume 检查 cwd，/compact 与 /skill 均先保存快照再替换当前状态。' },
      { n: '21', t: '固定任务集与确定性判分', m: '受控任务集产出状态、usage、审批与 metadata 完整的 run 目录', desc: '每 attempt 独立临时副本；version/hash manifest、结构化 transcript 与三类 oracle；显式审批策略、环境白名单、soft USD cap 和 harness 自测，临时目录不冒充 sandbox。' },
      { n: '22', t: '对照实验与证据收口', m: '对比三组的通过率、token 用量和费用', desc: 'A/B/C 递增消融、配对重复与随机顺序；冻结 git / pricing / task / config 和整轮预算；保留失败结果和实验条件。' },
      { n: '23', t: '发布与诚实边界', m: '在干净容器安装并跑通无密钥冒烟测试', desc: 'files allowlist、tarball 审计与全局命令；分别验证确定性的安装流程与真实模型调用。' },
    ],
  },
  {
    id: 'appendix',
    build: null,
    part: 'Appendix',
    title: 'API 提供商与格式',
    chapters: [
      { n: 'A', t: 'API 提供商选择', m: 'Anthropic 直连 / OpenRouter / 兼容端点', desc: 'Anthropic、OpenRouter 和 DeepSeek 的请求端点及兼容说明。' },
    ],
  },
]

export const CHAPTERS: ChapterWithPart[] = PARTS.flatMap((p) =>
  p.chapters.map((c) => ({ ...c, part: p.part, partTitle: p.title, partId: p.id, build: p.build }))
)

// Map from URL slug (filename without ext) to chapter number
export const SLUG_TO_N: Record<string, string> = {
  '00-intro': '00',
  '01-first-api-call': '01',
  '02-tool-use': '02',
  '03-agent-loop': '03',
  '04-write-edit': '04',
  '05-fetch-to-sdk': '05',
  '06-system-prompt': '06',
  '07-events': '07',
  '08-permissions': '08',
  '09-abort-retry': '09',
  '10-token-budget': '10',
  '11-prompt-caching': '11',
  '12-compaction': '12',
  '13-session': '13',
  '14-todo': '14',
  '15-subagents': '15',
  '16-delegation': '16',
  '17-skills': '17',
  '18-mcp-protocol': '18',
  '19-mcp-integration': '19',
  '20-terminal-ui': '20',
  '21-eval-harness': '21',
  '22-experiments': '22',
  '23-release': '23',
  'appendix-a-api-providers': 'A',
}

export const N_TO_SLUG: Record<string, string> = Object.fromEntries(
  Object.entries(SLUG_TO_N).map(([slug, n]) => [n, slug])
)

export const COURSE_BUILDS = PARTS.filter((part) => part.build !== null)
export const COURSE_CHAPTERS = CHAPTERS.filter((chapter) => chapter.n !== 'A')
