import type { AcceptanceItem, RunData, TroubleshootingItem } from './lab'

export const CHAPTER21_TEST_RUN: RunData = {
  id: 'chapter-21-harness-tests',
  command: 'npm test',
  provenance: 'expected',
  expectedOutput: '进程退出码为 0；harness 自测覆盖非法任务、超时、取消、预算、权限与环境白名单。具体测试数量以本机输出为准。',
  note: '行为预期，不是本次前端迁移执行测试得到的 observed 记录。',
}

export const CHAPTER21_TYPECHECK_RUN: RunData = {
  id: 'chapter-21-typecheck',
  command: 'npm run typecheck',
  provenance: 'expected',
  expectedOutput: 'TypeScript 检查退出码为 0，没有类型错误。',
  note: '行为预期；本机失败时应保留真实错误输出并先修复，不把它归成模型能力 fail。',
}

export const CHAPTER21_SMOKE_RUN: RunData = {
  id: 'chapter-21-smoke-eval',
  command: 'npm run eval -- --config eval/configs/smoke.json',
  provenance: 'expected',
  expectedOutput: [
    '在 eval/runs/ 下生成一个不可覆写的运行目录。',
    '每个 attempt 都有 attempt.json、transcript.json 和 oracle.json；中途失败也至少留下 attempt.json。',
    'pass / fail / timeout / budget_exceeded / infra_error / invalid_task / aborted 按定义归类；出现非 pass 不等于 harness 本身失败。',
  ].join('\n'),
  note: '这是归档与状态分类预期，不预填通过率、成本、样本数或绿色 PASS；真实结论必须引用本机归档。',
}

export const CHAPTER21_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-21-task-validation',
    kind: 'behavior',
    statement: '非法 manifest、越界 fixture 和 symlink 在调用模型前被归为 invalid_task。',
    successCriteria: 'controlled root 与 schemaVersion 校验生效，callModel 次数为 0；配置错误在创建运行归档前拒绝启动。',
  },
  {
    id: 'chapter-21-isolated-archive',
    kind: 'behavior',
    statement: '每次 attempt 使用独立临时副本，并留下不可覆写、可复核的证据链。',
    evidenceRef: CHAPTER21_SMOKE_RUN.id,
    successCriteria: '共享 fixture 不被修改或 reset；目录冲突拒绝覆盖；metadata、config / fixture / pricing hash 与完整 transcript 均可对账。',
  },
  {
    id: 'chapter-21-deterministic-oracles',
    kind: 'behavior',
    statement: 'exit code、file state 和结构化 transcript 三类 oracle 独立判分。',
    successCriteria: '不接受任意 JavaScript 回调；更改 renderer 文案或语言不会改变 transcript oracle 结果。',
  },
  {
    id: 'chapter-21-outcome-taxonomy',
    kind: 'behavior',
    statement: '能力失败、超时、超预算、基础设施故障和操作者取消被分别记录。',
    successCriteria: '七种顶层状态定义唯一；no_progress 保留在 runReason 并归入 fail；软预算超出的在飞请求仍如实记账。',
  },
  {
    id: 'chapter-21-policy-and-env',
    kind: 'behavior',
    statement: '显式权限策略与子进程环境白名单在所有 attempt 中生效。',
    successCriteria: 'allow_all_recorded 留存完整审批记录，deny_all 不执行危险工具；测试秘密不泄漏给工具子进程，但不把它误称 sandbox。',
  },
  {
    id: 'chapter-21-local-verification',
    kind: 'behavior',
    statement: '本机测试、类型检查和 smoke eval 都已运行，并抽查了实际归档。',
    evidenceRef: CHAPTER21_TEST_RUN.id,
    successCriteria: '按章末三步核查归档、抽样还原两个夹具，并注入极端 timeout 与预算；本地勾选本身不构成通过证据。',
  },
]

export const CHAPTER21_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-21-invalid-fixture',
    symptom: '任务在模型调用前变成 invalid_task，或运行目录根本没有创建',
    cause: 'manifest 版本、字段、fixture 路径或 symlink 超出受控边界；配置也可能在启动前校验失败。',
    check: '核对 controlled root、schemaVersion、真实路径与 hash，并确认 callModel 没有被调用。',
    fix: '修正任务或配置，不放宽路径校验来让题目勉强运行；配置启动错误与单题 invalid_task 分开处理。',
  },
  {
    id: 'chapter-21-status-confusion',
    symptom: '超时、预算和 provider 故障全被汇总成模型 fail',
    cause: '只根据 runAgent 是否 done 或 oracle 是否通过判断，没有保留 AbortSignal、usage 和错误来源。',
    check: '查看 runReason、计时器、结算 usage、provider 错误与 operator signal。',
    fix: '按七种 AttemptStatus 归类；infra_error 和 aborted 不计作模型能力失分，超预算的在飞请求仍入账。',
  },
  {
    id: 'chapter-21-cache-cost-skew',
    symptom: '配置之间的成本差异随执行顺序明显变化',
    cause: '第一个 attempt 建缓存、后续 attempt 读缓存，冷热成本被误当成配置能力差异。',
    check: '分桶检查 cache_read 与 cache_creation，记录 TTL、模型和精确公共前缀。',
    fix: '报告保留独立缓存桶；后续对照实验在配对块内打乱顺序，不用总输入 token 掩盖冷热偏差。',
  },
]
