# Build Your Own AI Agent

A TypeScript coding agent built without an agent framework. Requires Node.js 22+ on macOS or Linux.

From the [source repository](https://github.com/haoofun/build-your-own-ai-agent/tree/main/code):

```bash
cd code
npm ci
npm run verify
export ANTHROPIC_API_KEY=your-key
npm run dev
```

`npm run build` creates `dist/cli.js`. To install a local release candidate:

```bash
npm pack
npm install --global ./build-your-own-ai-agent-1.0.0.tgz
byoaa --help
byoaa --prompt 'Explain this repository'
```

The package is prepared for local installation; registry publication is a separate step.

Tools that write files, run shell commands, or call MCP require approval. Piped input denies those tools; it does not consume a queued line as approval. Permission prompts are not a sandbox. Only use trusted project instructions, Skill files and MCP server configurations.

Commands: `/help`, `/plan [off]`, `/cost`, `/context`, `/compact`, `/resume <file>`, `/skill <path>`, `/exit`. Options: `--verbose`, `--no-mcp`, `--session <file>`, `--model <id>`, `--max-turns <n>`. `/cost` uses the checked-in Haiku 4.5 reference rates; custom models require their own pricing.

Session snapshots are saved to `.byoaa/session.jsonl` in the working directory. They contain conversation text and loaded Skill bodies. This version requires the final Session shape, including `skills`; earlier chapter snapshots are intentionally rejected. Restore conversation state separately from filesystem state: changes already made to files are not rolled back.

Configure stdio MCP servers in `.byoaa-mcp.json`:

```json
{
  "servers": [
    {"alias": "example", "command": "node", "args": ["/absolute/path/server.mjs"], "protocol": "legacy", "requestTimeoutMs": 30000}
  ]
}
```

The CLI executes this configuration when starting in the project. `legacy` is the default; `auto` opts into modern negotiation with legacy fallback. Server processes receive the SDK's environment allowlist, not the agent's API key. A failing server is skipped. A timed-out call is not automatically retried, because execution may already have happened. SDK transport cleanup covers the direct server process, not arbitrary descendants it spawns.

Verification and learning material in the [repository](https://github.com/haoofun/build-your-own-ai-agent/tree/main/code):

- `npm run smoke:package`: offline installation and real runtime/tool smoke, no API key.
- `npm ci --prefix acceptance` then `npm run smoke:live` (Node 24+ for the external fixture server): bounded paid acceptance test with generated data; saves unique evidence.
- `npm run eval -- --config eval/configs/smoke.json`: run the controlled task set against the real model.
- `npm run experiment:prepare -- --out eval/runs/plan.json --repetitions 2 --seed 42 --max-usd 5`: freeze a clean checkout for the A/B/C experiment. Then `npm run experiment -- <plan.json>` and `npm run experiment:report -- <run-directory>/experiment.json`.

Eval tools run on temporary copies of the repository's controlled fixtures. Those copies are not a security boundary. Auto-approval is explicit in the config and recorded. Dollar and token budgets stop after settlement and may overshoot by an in-flight model request. No LLM judge is used.

[Course](https://build-your-own-ai-agent.com) · [Course outline](https://build-your-own-ai-agent.com/outline) · MIT for code.
