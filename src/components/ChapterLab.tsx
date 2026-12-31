import { useEffect, useRef, useState } from 'react'
import type { LabStep, RunData, SourceArtifact } from '../data/lab'
import DiffBlock from './DiffBlock'
import RunPanel from './RunPanel'
import { handleTabsKeyDown } from '../utils/tabs'
import { containDialogFocus } from '../utils/dialog'
import { lockPageScroll } from '../utils/scrollLock'

type Tab = 'diff' | 'source' | 'evidence'
const TABS = ['diff', 'source', 'evidence'] as const

interface Props {
  variant: 'rail' | 'drawer'
  steps: LabStep[]
  artifacts: SourceArtifact[]
  runs: RunData[]
}

interface SelectDetail { stepId: string; open: boolean }

export default function ChapterLab({ variant, steps, artifacts, runs }: Props) {
  const [selectedId, setSelectedId] = useState(steps[0]?.id ?? '')
  const [tab, setTab] = useState<Tab>('diff')
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const pendingSourceRef = useRef<string | null>(null)
  const sourceHandoffRef = useRef<string | null>(null)
  const closeHandledRef = useRef(true)
  const prefix = `chapter-lab-${variant}`
  const step = steps.find((candidate) => candidate.id === selectedId) ?? steps[0]
  const artifact = step ? artifacts.find((candidate) => candidate.id === step.sourceRef) : undefined
  const run = step?.evidenceRef ? runs.find((candidate) => candidate.id === step.evidenceRef) : undefined
  const stepIndex = step ? steps.findIndex((candidate) => candidate.id === step.id) + 1 : 0

  useEffect(() => {
    document.documentElement.dataset.labReady = 'true'
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<SelectDetail>).detail
      if (!detail || !steps.some((candidate) => candidate.id === detail.stepId)) return
      if (variant === 'drawer' && detail.open) {
        if (document.querySelector('dialog[open]')) return
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        setOpen(true)
      }
      setSelectedId(detail.stepId)
      setTab('diff')
    }
    window.addEventListener('byoa:lab-select', listener)
    return () => window.removeEventListener('byoa:lab-select', listener)
  }, [steps, variant])

  useEffect(() => {
    document.querySelectorAll<HTMLElement>('[data-lab-step-id]').forEach((element) => {
      const current = element.dataset.labStepId === selectedId
      element.dataset.current = String(current)
      if (current) element.setAttribute('aria-current', 'step')
      else element.removeAttribute('aria-current')
      const state = element.querySelector('[data-lab-step-state]')
      const nextState = current ? 'CURRENT · 已同步' : '可同步到实验台'
      if (state && state.textContent !== nextState) state.textContent = nextState
      const sync = element.querySelector<HTMLButtonElement>('.lab-sync-desktop')
      if (sync) {
        sync.disabled = current
        sync.textContent = current ? '已同步 ✓' : '同步 Diff / Source / Evidence'
        sync.title = current ? '当前阶段已同步到 Live Lab' : '同步当前阶段到 Live Lab'
      }
    })
  }, [selectedId])

  useEffect(() => {
    if (variant !== 'drawer') return
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      closeHandledRef.current = false
      dialog.showModal()
      requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }))
    } else if (!open && dialog.open) dialog.close()
  }, [open, variant])

  useEffect(() => {
    if (variant !== 'drawer' || !open) return
    return lockPageScroll()
  }, [open, variant])

  useEffect(() => {
    if (variant !== 'drawer' || open) return
    const sourceId = sourceHandoffRef.current
    if (!sourceId) return
    sourceHandoffRef.current = null
    if (document.querySelector('dialog[open]')) return
    // This effect follows the scroll-lock cleanup above. Scrolling while the
    // body is still fixed would leave the viewport at the old chapter offset.
    const source = document.getElementById(`source-${sourceId}`)
    source?.scrollIntoView({ block: 'start', behavior: 'instant' })
    source?.querySelector('summary')?.focus({ preventScroll: true })
  }, [open, variant])

  const finalizeClose = () => {
    if (variant !== 'drawer' || closeHandledRef.current) return
    closeHandledRef.current = true
    setOpen(false)
    const sourceId = pendingSourceRef.current
    pendingSourceRef.current = null
    if (sourceId) {
      sourceHandoffRef.current = sourceId
      const source = document.getElementById(`source-${sourceId}`)
      if (source instanceof HTMLDetailsElement) source.open = true
      window.history.pushState(null, '', `#source-${sourceId}`)
      return
    }
    requestAnimationFrame(() => {
      if (!document.querySelector('dialog[open]')) openerRef.current?.focus({ preventScroll: true })
    })
  }
  const requestClose = () => {
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
      // A rapid close/reopen cycle can leave the native close event undelivered
      // in Chromium. Finalize on the next task as an idempotent fallback; the
      // zero delay also keeps Source focus after native opener restoration.
      window.setTimeout(finalizeClose, 0)
    } else finalizeClose()
  }

  useEffect(() => {
    if (variant !== 'drawer') return
    const dialog = dialogRef.current
    if (!dialog) return
    // React does not consistently deliver programmatic dialog closes through
    // onClose. The native event runs after browser focus restoration, making
    // it the safe boundary for scroll cleanup and the optional Source handoff.
    dialog.addEventListener('close', finalizeClose)
    return () => dialog.removeEventListener('close', finalizeClose)
  }, [variant])

  if (!step) return null

  const lab = (
    <section className={`chapter-lab chapter-lab--${variant}`} aria-labelledby={`${prefix}-step-title`}>
      <header className="chapter-lab__head">
        <div className="chapter-lab__eyebrow"><span>LIVE LAB</span><span>STEP {String(stepIndex).padStart(2, '0')} / {String(steps.length).padStart(2, '0')}</span></div>
        <h2 className="chapter-lab__step-title" id={`${prefix}-step-title`}>{step.title}</h2>
        <span className="chapter-lab__file">{step.file} · {step.anchor}</span>
      </header>
      <div className="ab-tablist" role="tablist" aria-label="当前 CodeStep 的差异、源码与证据">
        {TABS.map((value) => (
          <button
            key={value}
            className="ab-tab"
            id={`${prefix}-tab-${value}`}
            type="button"
            role="tab"
            aria-selected={tab === value}
            aria-controls={`${prefix}-panel-${value}`}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => setTab(value)}
            onKeyDown={(event) => handleTabsKeyDown(event, TABS, tab, setTab)}
          >{value === 'diff' ? 'Diff' : value === 'source' ? 'Source' : 'Evidence'}</button>
        ))}
      </div>
      {variant === 'rail' && <p className="chapter-lab__scroll-hint">代码区可横向滚动 ↔；聚焦后可用方向键</p>}
      <div className="ab-tabpanel" id={`${prefix}-panel-diff`} role="tabpanel" aria-labelledby={`${prefix}-tab-diff`} hidden={tab !== 'diff'}>
        <DiffBlock file={step.file} anchor={step.anchor} lines={step.diff} />
      </div>
      <div className="ab-tabpanel" id={`${prefix}-panel-source`} role="tabpanel" aria-labelledby={`${prefix}-tab-source`} hidden={tab !== 'source'}>
        {artifact ? (
          <div className="chapter-lab__source">
            <p className="chapter-lab__source-stage">{artifact.stage} · 非最终参考实现</p>
            <pre tabIndex={0} aria-label={`${artifact.path} 完整阶段源码，可键盘滚动`}><code>{artifact.content}</code></pre>
            <a href={`#source-${artifact.id}`} onClick={(event) => {
              if (variant !== 'drawer') return
              event.preventDefault()
              pendingSourceRef.current = artifact.id
              requestClose()
            }}>在正文打开完整 Source ↓</a>
          </div>
        ) : <p className="chapter-lab__empty">找不到 sourceRef：{step.sourceRef}</p>}
      </div>
      <div className="ab-tabpanel" id={`${prefix}-panel-evidence`} role="tabpanel" aria-labelledby={`${prefix}-tab-evidence`} hidden={tab !== 'evidence'}>
        {run ? <RunPanel {...run} instanceId={`${variant}-${run.id}`} /> : <p className="chapter-lab__empty">本步是结构修改，没有独立运行证据。请在对应阶段完成后通过正文验收项亲自验证。</p>}
      </div>
      <p className="chapter-lab__note">同步不会移动正文滚动位置。完整 Source 始终可从正文进入；本地勾选不属于执行证据。</p>
    </section>
  )

  if (variant === 'rail') return <aside className="docs-lab" aria-label="Chapter 03 Live Lab">{lab}</aside>

  return (
    <dialog
      ref={dialogRef}
      className="lab-drawer"
      tabIndex={-1}
      aria-labelledby={`${prefix}-drawer-title`}
      onKeyDown={(event) => containDialogFocus(event.currentTarget, event)}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) requestClose()
      }}
    >
      <div className="lab-drawer__head">
        <h2 className="lab-drawer__title" id={`${prefix}-drawer-title`}>Live Lab / 当前修改</h2>
        <button ref={closeRef} className="ab-icon-btn" type="button" aria-label="关闭 Live Lab" onClick={requestClose}>×</button>
      </div>
      <div className="lab-drawer__body">{lab}</div>
    </dialog>
  )
}
