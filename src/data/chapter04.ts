import type { AcceptanceItem, RunData, TroubleshootingItem } from './lab'

export const CHAPTER04_CART_RUN: RunData = {
  id: 'chapter-04-cart-repair',
  command: 'npm run dev',
  provenance: 'simulated',
  expectedOutput: [
    'you> 跑一下 practice/cart 的测试，挂了就修好。',
    'bash        npm test                → Missing script: "test"',
    'bash        npm run                 → 只列出了 code 自己的 dev 脚本',
    'bash        find . -type f ...      → 看见 src/ 和 test/',
    'read_file   practice/cart           → EISDIR，这是个目录',
    'read_file   .../package.json        → ENOENT，这个文件不存在',
    'bash        ls -la practice/cart/',
    'read_file   .../README.md           → 知道该用 node --test',
    'bash        node --test             → exit 1，ERR_MODULE_NOT_FOUND: src/format.js',
    'read_file   test/cart.test.js',
    'read_file   src/cart.js',
    'write_file  src/format.js           → 按测试的断言实现 formatPrice',
    'bash        node --test             → exit 1，3 个测试 2 过 1 挂，TypeError',
    'edit_file   src/cart.js             → 给 reduce 补上初始值 0',
    'bash        node --test             → exit 0，3 个全过',
  ].join('\n'),
  note: '原章对一次教学运行的路径摘要，不是完整输出，也不是本次迁移重新调用模型得到的 PASS；不同模型的调用顺序和数量会变化。',
}

export const CHAPTER04_ACCEPTANCE: AcceptanceItem[] = [
  {
    id: 'chapter-04-exact-edit',
    kind: 'behavior',
    statement: 'write_file 与 edit_file 能分别完成整份写入和唯一精确替换。',
    successCriteria: 'old_string 为空、无变化、找不到或命中多处都会拒绝；含 $& 等字符的 new_string 按字面值写入。',
  },
  {
    id: 'chapter-04-grep-semantics',
    kind: 'behavior',
    statement: 'grep 能返回路径、行号和匹配行，并把退出码 1 解释为无匹配。',
    successCriteria: 'execFile 逐项传 pattern 与 path；无匹配不是进程异常，其他退出码仍保留 stdout / stderr。',
  },
  {
    id: 'chapter-04-command-result',
    kind: 'behavior',
    statement: 'bash 工具能把退出码、stdout 和 stderr 交回模型。',
    successCriteria: '成功和失败都使用统一格式；timeout 与 maxBuffer 生效，cd 不会跨调用保留。',
  },
  {
    id: 'chapter-04-tool-registry',
    kind: 'reflection',
    statement: '新增工具时只需维护一份定义与实现的对应关系。',
    successCriteria: '请求体发送 tools.map(tool => tool.definition)，agent 按名称找到 Tool 后执行 execute，不再有平行 runTool 分支表。',
  },
  {
    id: 'chapter-04-cart-repair',
    kind: 'behavior',
    statement: '在隔离练习目录中，agent 能根据失败测试定位、修改并重新验证。',
    evidenceRef: CHAPTER04_CART_RUN.id,
    successCriteria: '以读者本机最后一次 node --test 的真实退出码和断言结果判断，不把教学 transcript 或本地勾选当作通过。',
  },
]

export const CHAPTER04_TROUBLESHOOTING: TroubleshootingItem[] = [
  {
    id: 'chapter-04-non-unique-edit',
    symptom: 'edit_file 报 old_string 找不到或出现多次',
    cause: '模型给出的文本与文件当前内容不一致，或片段在文件里不是唯一项。',
    check: '重新 read_file，核对空白与当前内容，并计算 old_string 的出现次数。',
    fix: '扩大周围上下文直到 old_string 唯一；空串和 old_string === new_string 也应拒绝。',
  },
  {
    id: 'chapter-04-grep-exit-one',
    symptom: 'grep 没有匹配时被当成工具执行失败',
    cause: 'Node 会把非零退出码放进 rejected Promise，但 grep 的 1 也代表正常的无匹配。',
    check: '读取 ProcessError.code、stdout 和 stderr，区分 1 与其他退出码。',
    fix: 'code === 1 返回 No matches found；其他错误统一格式化，不丢弃进程输出。',
  },
  {
    id: 'chapter-04-missing-test-script',
    symptom: 'npm test 报 Missing script: test',
    cause: '当前目录或练习项目没有定义该脚本，不能据此判断产品测试失败。',
    check: '确认 cwd，列出文件并阅读 package.json / README；练习项目可直接使用 node --test。',
    fix: '让 agent 根据项目实际约定选择命令，并把真实退出码和输出回传，而不是预设 npm test 总存在。',
  },
]
