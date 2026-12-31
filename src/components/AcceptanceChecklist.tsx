import { useEffect, useState } from 'react'
import type { AcceptanceItem } from '../data/lab'

interface Props {
  chapterId: string
  items: AcceptanceItem[]
}

type ReaderChecks = Record<string, boolean>
const STORAGE_KEY = 'byoa-acceptance-v1'

export default function AcceptanceChecklist({ chapterId, items }: Props) {
  const [checks, setChecks] = useState<ReaderChecks>({})
  const [storageError, setStorageError] = useState(false)
  const validIds = new Set(items.map((item) => item.id))

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const restored: ReaderChecks = {}
      for (const [id, checked] of Object.entries(parsed)) {
        if (validIds.has(id) && checked === true) restored[id] = true
      }
      setChecks(restored)
    } catch {
      setStorageError(true)
    }
  }, [chapterId])

  const toggle = (id: string, checked: boolean) => {
    const next = { ...checks, [id]: checked }
    if (!checked) delete next[id]
    setChecks(next)
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : {}
      const all = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as ReaderChecks : {}
      for (const item of items) delete all[item.id]
      Object.assign(all, next)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }

  const completed = items.filter((item) => checks[item.id]).length
  return (
    <section className="ab-checklist" aria-labelledby={`acceptance-${chapterId}`}>
      <div className="ab-checklist__head">
        <h2 className="ab-checklist__title" id={`acceptance-${chapterId}`}>ACCEPTANCE / 读者验收</h2>
        <span className="ab-checklist__progress" role="status">{completed} / {items.length} 读者已确认</span>
      </div>
      {items.map((item) => {
        const inputId = `acceptance-${item.id}`
        return (
          <div className="ab-check" key={item.id}>
            <input id={inputId} type="checkbox" checked={Boolean(checks[item.id])} onChange={(event) => toggle(item.id, event.target.checked)} />
            <div className="ab-check__content">
              <label className="ab-check__label" htmlFor={inputId}>
                <span className="ab-check__statement">{item.statement}</span>
                {item.successCriteria && <span className="ab-check__criteria">{item.successCriteria}</span>}
                <span className="ab-check__kind">{item.kind === 'behavior' ? 'BEHAVIOR · 需亲自运行验证' : 'REFLECTION · 不自动判分'}</span>
              </label>
              {item.evidenceRef && <a className="ab-check__evidence" href={`#run-${item.evidenceRef}`}>查看参考证据 ↓</a>}
            </div>
          </div>
        )
      })}
      <p className="ab-checklist__note" role={storageError ? 'alert' : undefined}>{storageError ? '浏览器存储不可用；勾选仅在当前页面有效，刷新后可能丢失。' : 'LOCAL READER STATE · 勾选只代表你确认完成，不代表网站执行了测试或验收。'}</p>
    </section>
  )
}
