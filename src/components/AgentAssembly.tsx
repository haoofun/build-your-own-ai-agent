import { useState } from 'react'

const MODULES = [
  { id: 'core-loop', build: 'Build 01', name: 'Core Loop', zh: '核心闭环', description: '模型响应驱动工具、观察与下一次行动。' },
  { id: 'control-system', build: 'Build 02', name: 'Control System', zh: '可控运行', description: '权限、事件、取消与错误恢复进入同一条运行链。' },
  { id: 'memory-system', build: 'Build 03', name: 'Memory System', zh: '记忆系统', description: '上下文、缓存、压缩和 Session 共同管理长期任务。' },
  { id: 'delegation', build: 'Build 04', name: 'Delegation', zh: '计划与分工', description: '计划外化，子 Agent 在隔离上下文中返回证据。' },
  { id: 'open-interface', build: 'Build 05', name: 'Open Interface', zh: '开放接口', description: 'Skills 与 MCP 扩展能力，而不改写核心循环。' },
  { id: 'final-inspection', build: 'Build 06', name: 'Final Inspection', zh: '验证与交付', description: '固定任务、对照实验和发布审计让结果可复现。' },
]

export default function AgentAssembly() {
  const [current, setCurrent] = useState(0)
  const selected = MODULES[current]

  return (
    <div className="assembly">
      <div className="assembly__core">
        <span className="assembly__eyebrow" lang="en">MODEL CORE</span>
        <strong>同一个模型</strong>
        <span>不更换模型，不依赖 Agent 框架</span>
      </div>
      <div className="assembly__connector" aria-hidden="true">↓</div>
      <ol className="assembly__modules" aria-label="Agent 的六个能力模块">
        {MODULES.map((module, index) => (
          <li key={module.id}>
            <button
              className="assembly__module"
              type="button"
              data-state={index === current ? 'current' : 'idle'}
              aria-current={index === current ? 'step' : undefined}
              aria-pressed={index === current}
              onClick={() => setCurrent(index)}
            >
              <span className="assembly__index">{String(index + 1).padStart(2, '0')}</span>
              <span><strong lang="en">{module.name}</strong><span>{module.zh}</span></span>
              <span className="assembly__description">{module.description}</span>
              <span className="assembly__state">{module.build}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="assembly__actions">
        <p className="assembly__status" role="status" aria-live="polite">
          当前查看：{selected.zh}。{selected.description}
        </p>
        <a className="assembly__build-link" href={`/outline#list-part-${selected.id}`} aria-label={`在 Build Map 查看 ${selected.build} ${selected.zh}`}>
          查看 {selected.build} →
        </a>
      </div>
    </div>
  )
}
