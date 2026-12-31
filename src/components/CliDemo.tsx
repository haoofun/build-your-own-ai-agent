import { useEffect, useRef, useState } from 'react'
import { handleTabsKeyDown } from '../utils/tabs'
import { useReducedMotion } from '../utils/useReducedMotion'

type View = 'chat' | 'agent'
const VIEWS = ['chat', 'agent'] as const
const PROMPT = '修复 cart 的 bug，跑 npm test 直到测试通过'

const AGENT_SCRIPT = [
  { kind: 'thought', text: '轮 1 · 先跑测试，观察失败，而不是直接猜修改。' },
  { kind: 'tool', text: '→ bash  command: npm test' },
  { kind: 'result', text: '← 模拟工具结果 · exit 1\nFAIL test/cart.test.js\n期望 75，实际 25' },
  { kind: 'thought', text: '轮 2 · 读取 src/cart.js，确认 applyDiscount 把“减免”当成了“保留”。' },
  { kind: 'tool', text: '→ read_file  path: src/cart.js' },
  { kind: 'result', text: '← 模拟源码\nreturn total * rate; // bug' },
  { kind: 'tool', text: '→ edit_file\n− return total * rate;\n+ return total * (1 - rate);' },
  { kind: 'thought', text: '轮 3 · 修改后重新运行，证据必须来自新的观察。' },
  { kind: 'result', text: '← 模拟工具结果 · exit 0\nPASS test/cart.test.js · 2 passed（仅演示）' },
  { kind: 'answer', text: '模拟结论：测试 → 观察 → 修改 → 再测试。真正让 Agent 行动的是这层客户端循环。' },
]

// Give readers enough time to connect each action with its observation.
const STEP_DELAY: Record<string, number> = {
  thought: 1800,
  tool: 1600,
  result: 2600,
  answer: 2400,
}

export default function CliDemo() {
  const [view, setView] = useState<View>('chat')
  const [playing, setPlaying] = useState(false)
  const [visibleCount, setVisibleCount] = useState(0)
  const [hasRun, setHasRun] = useState(false)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    if (view !== 'agent') return
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTo({ top: transcript.scrollHeight, behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [view, visibleCount, hasRun, reducedMotion])

  useEffect(() => {
    if (!playing || view !== 'agent') return
    if (reducedMotion || visibleCount >= AGENT_SCRIPT.length) {
      setVisibleCount(AGENT_SCRIPT.length)
      setPlaying(false)
      setHasRun(true)
      return
    }
    const currentKind = AGENT_SCRIPT[Math.max(0, visibleCount - 1)]?.kind ?? 'thought'
    const timer = window.setTimeout(() => setVisibleCount((count) => count + 1), STEP_DELAY[currentKind])
    return () => window.clearTimeout(timer)
  }, [playing, view, visibleCount, reducedMotion])

  const selectView = (next: View) => {
    setView(next)
    if (next !== 'agent') setPlaying(false)
  }

  const start = () => {
    if (hasRun || visibleCount === 0 || visibleCount >= AGENT_SCRIPT.length) setVisibleCount(1)
    setHasRun(false)
    setPlaying(true)
  }

  const actionLabel = playing
    ? '暂停回放'
    : hasRun
      ? '重新回放（约 20 秒）'
      : visibleCount > 0
        ? '继续回放'
        : '播放 Agent 循环（约 20 秒）'

  return (
    <div className="contrast-demo">
      <div className="contrast-demo__intro">
        <span className="ab-badge ab-badge--warning">SIMULATED · 未连接模型或文件系统</span>
        <h3>同一个问题，两种结果</h3>
        <p>把“{PROMPT}”分别交给 Chat 与 Agent。差别不在模型会不会回答，而在客户端能否执行、观察并继续。</p>
        <div className="ab-tablist contrast-demo__tabs" role="tablist" aria-label="Chat 与 Agent 成果对比">
          {VIEWS.map((value) => (
            <button
              key={value}
              id={`contrast-tab-${value}`}
              className="ab-tab"
              type="button"
              role="tab"
              aria-selected={view === value}
              aria-controls={`contrast-panel-${value}`}
              tabIndex={view === value ? 0 : -1}
              onClick={() => selectView(value)}
              onKeyDown={(event) => handleTabsKeyDown(event, VIEWS, view, selectView)}
            >
              {value === 'chat' ? 'Chat · 给建议' : 'Agent · 完成循环'}
            </button>
          ))}
        </div>
      </div>

      <div className="contrast-demo__workbench">
        <section id="contrast-panel-chat" role="tabpanel" aria-labelledby="contrast-tab-chat" hidden={view !== 'chat'}>
          <div className="contrast-demo__transcript" tabIndex={0} role="region" aria-label="Chat 示例回答，可键盘滚动">
            <p className="contrast-demo__prompt">you&gt; {PROMPT}</p>
            <p>assistant&gt; applyDiscount 很可能把 rate 用反了。你可以把 total * rate 改成 total * (1 - rate)，再跑一次测试。</p>
            <div className="contrast-demo__boundary"><strong>建议之后的断点</strong><span>它改不动文件，也跑不了测试；执行和验证仍然留给你。</span></div>
          </div>
        </section>

        <section id="contrast-panel-agent" role="tabpanel" aria-labelledby="contrast-tab-agent" hidden={view !== 'agent'}>
          <div ref={transcriptRef} className="contrast-demo__transcript" tabIndex={0} role="region" aria-label="Agent 模拟回放，可键盘滚动" aria-live="off">
            <p className="contrast-demo__prompt">you&gt; {PROMPT}</p>
            {!hasRun && !playing && visibleCount === 0 && <p className="contrast-demo__empty">约 20 秒逐条呈现，可随时暂停。这里只回放教学脚本，不会执行真实命令。</p>}
            {!hasRun && !playing && visibleCount > 0 && <p className="contrast-demo__empty" role="status">已暂停在第 {visibleCount} / {AGENT_SCRIPT.length} 条；可从当前位置继续。</p>}
            {AGENT_SCRIPT.slice(0, visibleCount).map((line, index) => {
              const isCurrent = playing && index === visibleCount - 1
              return (
                <pre
                  key={`${line.kind}-${index}`}
                  className={`contrast-demo__line contrast-demo__line--${line.kind}${isCurrent ? ' is-current' : ''}`}
                  aria-current={isCurrent ? 'step' : undefined}
                >{line.text}</pre>
              )
            })}
            {playing && <p className="contrast-demo__empty" role="status">慢速回放中 · 第 {visibleCount} / {AGENT_SCRIPT.length} 条</p>}
            {hasRun && <p className="contrast-demo__empty" role="status">模拟回放完成；没有真实命令被执行。</p>}
          </div>
          <div className="contrast-demo__actions">
            <button className="ab-btn ab-btn--blue" type="button" onClick={playing ? () => setPlaying(false) : start} aria-pressed={playing}>
              {actionLabel}
            </button>
            <span className="contrast-demo__playback-note">慢速逐步呈现 · 可暂停</span>
          </div>
        </section>
      </div>
    </div>
  )
}
