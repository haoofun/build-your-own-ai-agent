import type { AcceptanceItem, TroubleshootingItem } from './lab'

export const CHAPTER08_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-08-prepare-before-approval',
    kind: 'behavior',
    statement: '无效工具参数在询问用户之前就被拒绝，且不会产生副作用。',
    successCriteria: '故障注入传入错误类型的 input；审批次数和 execute 调用次数都为 0，模型收到结构化错误。',
  },
  {
    id: 'chapter-08-fail-closed',
    kind: 'behavior',
    statement: '受控工具缺少审批 hook、未获 continue 或被用户拒绝时都不会执行。',
    successCriteria: 'prepared.execute 只在 beforeToolCall 返回 continue 后运行；拒绝以 isError ToolResult 回传而不是终止 runAgent。',
  },
  {
    id: 'chapter-08-approval-scope',
    kind: 'behavior',
    statement: '会话授权键精确绑定路径或 cwd + 完整命令，不能跨目标复用。',
    successCriteria: 'npm test 不放行 npm publish；切换 cwd 会重新询问；路径审批与实际文件操作共用 env.absolutePath。',
  },
  {
    id: 'chapter-08-refusal-recovery',
    kind: 'behavior',
    statement: '模型收到拒绝原因后会解释限制、改换安全方案或询问，而不是原样重试。',
    successCriteria: '真实验收先拒绝一次 bash；下一次模型请求能看到拒绝 tool_result，且不能原样撞满 maxTurns。',
  },
  {
    id: 'chapter-08-permission-boundary',
    kind: 'reflection',
    statement: '能解释交互审批与操作系统 sandbox 的区别。',
    successCriteria: '能指出免审 read_file、软链接、TOCTOU 和已放行子进程仍可能越过交互层边界；会话授权不会跨进程保存。',
  },
]

export const CHAPTER08_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-08-invalid-input-prompts',
    symptom: '参数明显非法，却仍然弹出权限确认',
    cause: '审批被放在 prepare 之前，或 prepare 未真正完成解析与失败返回。',
    check: '记录 prepare、beforeToolCall、execute 的顺序和调用次数，注入 { command: 42 }。',
    fix: '只在 prepare 成功并生成 PreparedToolCall 后进入审批；无效输入直接形成结构化 ToolResult。',
  },
  {
    id: 'chapter-08-denial-retry-loop',
    symptom: '用户拒绝后，模型反复提交同一个危险操作',
    cause: '拒绝被当成进程异常，或 tool_result 没说明不得重复以及可选的下一步。',
    check: '检查拒绝是否带 isError / is_error 回传，并查看下一次模型请求的完整 messages。',
    fix: '保留 loop，明确写入 PERMISSION_DENIED、不要重复同一动作、解释限制或选择更安全替代方案。',
  },
  {
    id: 'chapter-08-wrong-approval-target',
    symptom: '批准的是一个路径或目录，实际副作用却落在另一个目标',
    cause: '审批 key 与 execute 分别解析相对路径，或授权只记录命令前缀。',
    check: '对比 env.cwd、absolutePath、approvalKey 和实际系统调用参数；覆盖换 cwd 与相似命令测试。',
    fix: '创建 env 时固定 cwd，审批与执行共用 absolutePath；bash 授权使用当前 cwd 下的完整命令。',
  },
]
