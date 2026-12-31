import { useEffect, useMemo, useState } from 'react'
import { COURSE_CHAPTERS, N_TO_SLUG, PARTS, type Chapter, type Part } from '../data/chapters'
import { handleTabsKeyDown } from '../utils/tabs'

type View = 'blueprint' | 'list'
type Filter = 'all' | 'incomplete' | 'complete'
type ReaderState = Record<string, boolean>

const VIEWS = ['blueprint', 'list'] as const
const STORAGE_KEY = 'byoa-reader-v1'
const VALID_SLUGS = new Set(Object.values(N_TO_SLUG))

function ChapterRow({ chapter, checked, onToggle, detailed = false, prefix }: {
  chapter: Chapter
  checked: boolean
  onToggle: (slug: string, checked: boolean) => void
  detailed?: boolean
  prefix: string
}) {
  const slug = N_TO_SLUG[chapter.n]
  const inputId = `${prefix}-reader-${slug}`
  return (
    <li className="build-map-chapter" data-complete={checked}>
      <a href={`/${slug}`} className="build-map-chapter__link">
        <span className="build-map-chapter__number">{chapter.n}</span>
        <span className="build-map-chapter__body">
          <strong>{chapter.t}</strong>
          <span>{chapter.m}</span>
          {detailed && <small>{chapter.desc}</small>}
        </span>
        <span className="build-map-chapter__arrow" aria-hidden="true">→</span>
      </a>
      <label className="build-map-chapter__check" htmlFor={inputId}>
        <input id={inputId} type="checkbox" checked={checked} onChange={(event) => onToggle(slug, event.target.checked)} />
        <span>{checked ? '已标记读过' : '标记为读过'}</span>
      </label>
    </li>
  )
}

function PartChapters({ part, filter, readerState, onToggle, detailed, prefix }: {
  part: Part
  filter: Filter
  readerState: ReaderState
  onToggle: (slug: string, checked: boolean) => void
  detailed?: boolean
  prefix: string
}) {
  const chapters = part.chapters.filter((chapter) => {
    const checked = Boolean(readerState[N_TO_SLUG[chapter.n]])
    return filter === 'all' || (filter === 'complete' ? checked : !checked)
  })
  if (!chapters.length) return null

  return (
    <section className="build-map-part" data-build={part.build ?? 'aux'} aria-labelledby={`${prefix}-part-${part.id}`}>
      <header className="build-map-part__head">
        <span className="build-map-part__label">{part.part}</span>
        <h2 id={`${prefix}-part-${part.id}`}>{part.title}</h2>
        {part.sub && <span>{part.sub}</span>}
      </header>
      {part.goal && <p className="build-map-part__goal">{part.goal}</p>}
      {part.exit && <p className="build-map-part__exit"><strong>BUILD EXIT →</strong> {part.exit}</p>}
      <ol className="build-map-part__chapters">
        {chapters.map((chapter) => (
          <ChapterRow key={chapter.n} chapter={chapter} checked={Boolean(readerState[N_TO_SLUG[chapter.n]])} onToggle={onToggle} detailed={detailed} prefix={prefix} />
        ))}
      </ol>
    </section>
  )
}

export default function BuildMapView() {
  const [view, setView] = useState<View>('blueprint')
  const [filter, setFilter] = useState<Filter>('all')
  const [readerState, setReaderState] = useState<ReaderState>({})
  const [enhanced, setEnhanced] = useState(false)
  const [storageError, setStorageError] = useState(false)

  useEffect(() => {
    setEnhanced(true)
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const restored: ReaderState = {}
      for (const [slug, checked] of Object.entries(parsed)) {
        if (VALID_SLUGS.has(slug) && checked === true) restored[slug] = true
      }
      setReaderState(restored)
    } catch {
      setStorageError(true)
    }
  }, [])

  useEffect(() => {
    if (!enhanced) return
    const match = window.location.hash.match(/^#(blueprint|list)-part-(.+)$/)
    if (!match || !PARTS.some((part) => part.id === match[2])) return
    const targetView = match[1] as View
    if (view !== targetView) {
      setView(targetView)
      return
    }
    const frame = requestAnimationFrame(() => {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: 'start' })
    })
    return () => cancelAnimationFrame(frame)
  }, [enhanced, view])

  const completed = useMemo(() => COURSE_CHAPTERS.filter((chapter) => readerState[N_TO_SLUG[chapter.n]]).length, [readerState])
  const hasAnyMarks = Object.values(readerState).some(Boolean)
  const visibleCounts = useMemo(() => {
    const count = (parts: Part[]) => parts.flatMap((part) => part.chapters).filter((chapter) => {
      const checked = Boolean(readerState[N_TO_SLUG[chapter.n]])
      return filter === 'all' || (filter === 'complete' ? checked : !checked)
    }).length
    return {
      blueprint: count(PARTS.filter((part) => part.id !== 'appendix')),
      list: count(PARTS),
    }
  }, [filter, readerState])

  const toggle = (slug: string, checked: boolean) => {
    const next = { ...readerState, [slug]: checked }
    if (!checked) delete next[slug]
    setReaderState(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }

  const clear = () => {
    setReaderState({})
    try {
      localStorage.removeItem(STORAGE_KEY)
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }

  return (
    <div className="build-map-view">
      <div className="build-map-toolbar" hidden={!enhanced}>
        <div className="ab-tablist build-map-view__tabs" role="tablist" aria-label="Build Map 视图">
          <button id="build-map-tab-blueprint" className="ab-tab" type="button" role="tab" aria-selected={view === 'blueprint'} aria-controls="build-map-blueprint" tabIndex={view === 'blueprint' ? 0 : -1} onClick={() => setView('blueprint')} onKeyDown={(event) => handleTabsKeyDown(event, VIEWS, view, setView)}>蓝图视图</button>
          <button id="build-map-tab-list" className="ab-tab" type="button" role="tab" aria-selected={view === 'list'} aria-controls="build-map-list" tabIndex={view === 'list' ? 0 : -1} onClick={() => setView('list')} onKeyDown={(event) => handleTabsKeyDown(event, VIEWS, view, setView)}>列表视图</button>
        </div>
        <div className="build-map-filters" aria-label="按本地阅读状态筛选">
          {(['all', 'incomplete', 'complete'] as const).map((value) => (
            <button key={value} type="button" className="ab-btn ab-btn--quiet" aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'all' ? '全部章节' : value === 'incomplete' ? '未标记' : '已标记'}</button>
          ))}
        </div>
      </div>

      <div className="build-map-progress">
        <div>
          <strong>{completed} / {COURSE_CHAPTERS.length}</strong>
          <span>章已由你标记为读过 · 全书正文章节（含 Pre-flight，不含附录）</span>
          <progress value={completed} max={COURSE_CHAPTERS.length} aria-label="已标记读过的全书正文章节">{completed} / {COURSE_CHAPTERS.length}</progress>
        </div>
        <button className="ab-btn ab-btn--quiet" type="button" onClick={clear} disabled={!hasAnyMarks} hidden={!enhanced}>清空本地标记</button>
      </div>
      <p className="build-map-privacy">LOCAL READER STATE · 勾选只保存在当前浏览器，不代表测试或验收已经自动通过。</p>
      {storageError && <p className="build-map-storage-error" role="alert">浏览器存储不可用或数据无法读取。本次页面内勾选仍有效，但刷新后可能丢失。</p>}

      <div id="build-map-blueprint" className="build-map-blueprint" role={enhanced ? 'tabpanel' : undefined} aria-labelledby={enhanced ? 'build-map-tab-blueprint' : undefined} hidden={!enhanced || view !== 'blueprint'}>
        <h2 className="sr-only">课程蓝图</h2>
        <div className={`build-map-blueprint__flow${enhanced && filter !== 'all' ? ' is-filtered' : ''}`}>
          {PARTS.filter((part) => part.id !== 'appendix').map((part) => <PartChapters key={part.id} part={part} filter={filter} readerState={readerState} onToggle={toggle} prefix="blueprint" />)}
        </div>
        {enhanced && visibleCounts.blueprint === 0 && (
          <div className="build-map-empty">
            <p role="status">{filter === 'complete' ? '还没有已标记读过的章节。' : '所有课程章节都已标记为读过。'}</p>
            <button className="ab-btn ab-btn--quiet" type="button" onClick={() => setFilter('all')}>显示全部章节</button>
          </div>
        )}
      </div>

      <div id="build-map-list" className="build-map-list" role={enhanced ? 'tabpanel' : undefined} aria-labelledby={enhanced ? 'build-map-tab-list' : undefined} hidden={enhanced && view !== 'list'}>
        <h2 className={enhanced ? 'sr-only' : 'build-map-fallback-title'}>完整章节列表（含附录）</h2>
        {PARTS.map((part) => <PartChapters key={part.id} part={part} filter={filter} readerState={readerState} onToggle={toggle} detailed prefix="list" />)}
        {enhanced && visibleCounts.list === 0 && (
          <div className="build-map-empty">
            <p role="status">{filter === 'complete' ? '还没有已标记读过的章节。' : '所有章节（含附录）都已标记为读过。'}</p>
            <button className="ab-btn ab-btn--quiet" type="button" onClick={() => setFilter('all')}>显示全部章节</button>
          </div>
        )}
      </div>
    </div>
  )
}
