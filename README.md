# Build Your Own AI Agent

用 TypeScript 从零写一个编码 agent。它能读写文件、执行命令、根据结果继续行动，全程不用 agent 框架。

[开始阅读](https://build-your-own-ai-agent.com/00-intro) · [课程大纲](https://build-your-own-ai-agent.com/outline)

第 00–05 章从一次 HTTP 请求写到 SDK 版 agent loop。第 06–23 章是实现笔记，依次介绍权限、取消、上下文管理、会话恢复、Todo、只读子 agent、Skills、MCP 和评测。

## 运行参考实现

需要 Node.js 22 或更高版本，支持 macOS 和 Linux。在仓库根目录运行：

```bash
cd code
npm ci
npm run verify
npm run dev
```

`verify` 跑类型检查、测试和构建，无需 API key。`dev` 会启动交互式 CLI，调用模型需要配置 `ANTHROPIC_API_KEY`，可放在 `code/.env` 里。安装和可用命令见 [CLI 说明](code/README.md)。

- `cli-checkpoint-15`：第 15 章结束时的代码与测试。
- `cli-reference-v1.0.0`：完整 CLI 参考实现。
- `site-v0.1.0`：本次课程站点版本。

## 本地预览网站

在仓库根目录运行：

```bash
npm ci
npm run dev
npm run build
```

网站用 Astro 构建，课程正文放在 `src/content/docs/`。Cloudflare Pages 使用 `npm run build`，输出目录为 `dist/`，Node.js 版本为 22。

代码采用 [MIT](LICENSE)，书稿文字采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。
