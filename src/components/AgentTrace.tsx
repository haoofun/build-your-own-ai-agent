/* ──────────────────────────────────────────────────────────────────────────
 * AgentTrace —— 全书的招牌可视化：一条真实的 agent 执行链，逐步回放。
 * 正文教学孤岛（每章一个，展示本章新增的那一圈 loop）。每个事件都标注角色
 * （user / assistant / tool_use / tool_result / permission …），让「谁发的、
 * 模型走到循环第几步」一眼可读。播放 / 上一步 / 下一步 / 重置 + 键盘 ←→/空格/R，
 * 尊重 prefers-reduced-motion。无 JS / 电子书路径降级为 StaticIsland（全展开）。
 * 对齐设计系统 components/trace/AgentTrace.jsx。
 * ────────────────────────────────────────────────────────────────────────── */
import { useState, useEffect, useRef } from 'react'
import { TraceList, IslandHeader, type IslandEvent } from './islandShared'

interface Props {
  events?: IslandEvent[]
  title?: string
  subtitle?: string
  autoPlay?: boolean
  speed?: number
  interactive?: boolean
  height?: number
}

function ctrlBtn(primary: boolean, disabled?: boolean): React.CSSProperties {
  return {
    fontFamily: 'var(--font-mono)', fontSize: 'var(--ab-text-xs)',
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1,
    minWidth: '44px', minHeight: '44px', padding: '8px 11px', borderRadius: 'var(--radius-sm)',
    border: '1px solid ' + (primary ? 'var(--ab-text-primary)' : 'var(--ab-border-strong)'),
    background: primary ? 'var(--ab-text-primary)' : 'transparent',
    color: primary ? 'var(--bg)' : 'var(--ab-text-secondary)',
  }
}

export default function AgentTrace({
  events = DEFAULT_EVENTS,
  title = 'agent loop',
  subtitle = 'npx tsx cli.ts',
  autoPlay = false,
  speed = 1100,
  interactive = false,
  height = 420,
}: Props) {
  const total = events.length
  // SSR and the first client render intentionally match: the complete trace is
  // visible without JS, then motion preferences are applied after mounting.
  const [reduced, setReduced] = useState(true)
  const [animated, setAnimated] = useState(false)
  const [revealed, setRevealed] = useState(total)
  const [playing, setPlaying] = useState(false)
  const [decisions, setDecisions] = useState<Record<number, string>>({})

  const done = revealed >= total
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = (matches: boolean, initialize: boolean) => {
      setReduced(matches)
      setAnimated(!matches)
      if (matches) {
        setRevealed(total)
        setPlaying(false)
      } else if (initialize) {
        setRevealed(1)
        setPlaying(autoPlay)
      }
    }
    apply(media.matches, true)
    const listener = (event: MediaQueryListEvent) => apply(event.matches, false)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [autoPlay, total])

  useEffect(() => {
    if (reduced) return
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [revealed, decisions, reduced])

  useEffect(() => {
    if (!playing || done) return
    const t = setTimeout(() => setRevealed((r) => Math.min(total, r + 1)), speed)
    return () => clearTimeout(t)
  }, [playing, revealed, done, speed, total])

  useEffect(() => { if (done) setPlaying(false) }, [done])

  const reset = () => { setRevealed(reduced ? total : 1); setDecisions({}); setPlaying(autoPlay && !reduced) }
  const step = (d: number) => { setPlaying(false); setRevealed((r) => Math.max(1, Math.min(total, r + d))) }
  const toggle = () => { if (done) reset(); else setPlaying((p) => !p) }

  const onKey = (e: React.KeyboardEvent) => {
    // Shortcut keys belong to the trace itself. Buttons and the scrollable
    // transcript keep their native Space / arrow-key behavior.
    if (e.target !== e.currentTarget) return
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
    else if (e.key === ' ') { e.preventDefault(); toggle() }
    else if (e.key.toLowerCase() === 'r') { e.preventDefault(); reset() }
  }

  return (
    <div
      className="agent-trace"
      tabIndex={0}
      role="region"
      aria-label={`${title} 教学回放；聚焦此区域后，左右方向键单步，空格播放或暂停，R 重置`}
      onKeyDown={onKey}
      style={{
        border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
        background: 'var(--bg)', boxShadow: 'var(--ab-shadow-flat)', overflow: 'hidden',
        fontFamily: 'var(--font-sans)',
      }}
    >
      <IslandHeader title={title} subtitle={subtitle} />

      <div ref={scrollRef} className="agent-trace__viewport" tabIndex={0} role="region" aria-label={`${title} 回放内容，可键盘滚动`} style={{ height: height + 'px' }}>
        <TraceList
          events={events}
          revealed={revealed}
          animate={animated}
          interactive={interactive}
          decisions={decisions}
          onResolve={(i, d) => { setDecisions((s) => ({ ...s, [i]: d })); if (revealed < total) setPlaying(autoPlay && !reduced) }}
        />
      </div>

      <div className="agent-trace__controls">
        <button type="button" onClick={toggle} style={ctrlBtn(true)}>{done ? '↻ 重放' : playing ? '❙❙ 暂停' : '▶ 播放'}</button>
        <button type="button" onClick={() => step(-1)} disabled={revealed <= 1} style={ctrlBtn(false, revealed <= 1)}>← 上一步</button>
        <button type="button" onClick={() => step(1)} disabled={done} style={ctrlBtn(false, done)}>下一步 →</button>
        <button type="button" onClick={reset} style={ctrlBtn(false)}>重置</button>
        <span className="agent-trace__controls-spacer" aria-hidden="true" />
        <span className="agent-trace__count">{Math.min(revealed, total)} / {total}</span>
        <div className="agent-trace__progress" aria-hidden="true">
          <div
            style={{
              width: '100%', height: '100%', background: 'var(--ab-text-primary)',
              transform: `scaleX(${Math.min(revealed, total) / total})`,
              transformOrigin: 'left',
              transition: 'transform .3s var(--ease, ease)',
            }}
          />
        </div>
      </div>
    </div>
  )
}

// 默认演示：ch04 里程碑——修一个失败的测试（跑→看→改→再跑）
const DEFAULT_EVENTS: IslandEvent[] = [
  { role: 'user', text: 'tests/sum.test.ts 挂了，帮我修一下。' },
  { role: 'assistant', text: '我先把测试跑一遍，看失败在哪。' },
  { role: 'tool_use', name: 'bash', input: { command: 'npx vitest run sum.test.ts' } },
  { role: 'permission', text: '执行 bash', decision: 'allowed' },
  { role: 'tool_result', exit: 1, isError: true, text: 'FAIL  sum.test.ts > adds two numbers\n  expected 5, received 6' },
  { role: 'assistant', text: '差 1，典型 off-by-one。读一下实现。' },
  { role: 'tool_use', name: 'read_file', input: { path: 'src/sum.ts' } },
  { role: 'tool_result', exit: 0, text: 'export const sum = (a, b) => a + b + 1;' },
  { role: 'assistant', text: '末尾多加了 1，去掉它。' },
  { role: 'tool_use', name: 'edit_file', input: { path: 'src/sum.ts', old_string: 'a + b + 1', new_string: 'a + b' } },
  { role: 'permission', text: '写入 src/sum.ts', decision: 'allowed' },
  { role: 'tool_result', exit: 0, text: 'edited src/sum.ts · 1 change' },
  { role: 'tool_use', name: 'bash', input: { command: 'npx vitest run sum.test.ts' } },
  { role: 'tool_result', exit: 0, text: 'PASS  sum.test.ts (1 test)' },
  { role: 'assistant', final: true, text: '修好了：sum 多加了 1，已删除，测试全部通过。' },
]

export { DEFAULT_EVENTS as AGENT_TRACE_DEMO }
