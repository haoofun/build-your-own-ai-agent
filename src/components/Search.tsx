import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import Fuse, { type FuseResult } from 'fuse.js'
import { CHAPTERS, N_TO_SLUG } from '../data/chapters'
import { containDialogFocus } from '../utils/dialog'
import { lockPageScroll } from '../utils/scrollLock'

interface SearchDoc {
  slug: string
  title: string
  description: string
  text: string
}

interface ResultItem {
  key: string
  href: string
  title: string
  detail: ReactNode
}

type IndexStatus = 'idle' | 'loading' | 'ready' | 'error'

function buildSnippet(result: FuseResult<SearchDoc>): ReactNode {
  const { item, matches } = result
  const textMatch = matches?.find((match) => match.key === 'text' && match.indices.length)
  if (!textMatch) return item.description || item.text.slice(0, 100)

  const [start, end] = textMatch.indices[0]
  const source = item.text
  const from = Math.max(0, start - 36)
  const to = Math.min(source.length, end + 1 + 48)
  return (
    <>
      {from > 0 && '…'}
      {source.slice(from, start)}
      <strong>{source.slice(start, end + 1)}</strong>
      {source.slice(end + 1, to)}
      {to < source.length && '…'}
    </>
  )
}

function SearchIcon() {
  return (
    <svg className="search-trigger-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
    </svg>
  )
}

export default function Search() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [indexStatus, setIndexStatus] = useState<IndexStatus>('idle')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const fuseRef = useRef<Fuse<SearchDoc> | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const openSearch = useCallback(() => {
    if (dialogRef.current?.open) {
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    // Do not stack a second modal over navigation or Live Lab. Besides being
    // confusing, stacked owners would independently unlock body scrolling.
    if (document.querySelector('dialog[open]')) return
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : triggerRef.current
    setOpen(true)
  }, [])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openSearch()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [openSearch])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      requestAnimationFrame(() => inputRef.current?.focus())
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    return lockPageScroll()
  }, [open])

  useEffect(() => {
    if (!open || fuseRef.current || indexStatus === 'loading') return
    const controller = new AbortController()
    setIndexStatus('loading')
    fetch('/search-index.json', { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Search index returned ${response.status}`)
        return response.json()
      })
      .then((docs: SearchDoc[]) => {
        if (!Array.isArray(docs)) throw new Error('Search index is not an array')
        fuseRef.current = new Fuse(docs, {
          keys: [
            { name: 'title', weight: 2 },
            { name: 'description', weight: 1.5 },
            { name: 'text', weight: 1 },
          ],
          includeMatches: true,
          ignoreLocation: true,
          threshold: 0.3,
          minMatchCharLength: 2,
        })
        setIndexStatus('ready')
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setIndexStatus('error')
      })
    return () => controller.abort()
  }, [open, loadAttempt])

  const trimmed = query.trim()
  const chapterItems: ResultItem[] = CHAPTERS.map((chapter) => ({
    key: chapter.n,
    href: `/${N_TO_SLUG[chapter.n]}`,
    title: `${chapter.n} · ${chapter.t}`,
    detail: chapter.m,
  }))
  const items: ResultItem[] = trimmed
    ? indexStatus === 'ready' && fuseRef.current
      ? fuseRef.current.search(trimmed, { limit: 20 }).map((result) => ({
          key: result.item.slug,
          href: `/${result.item.slug}`,
          title: result.item.title,
          detail: buildSnippet(result),
        }))
      : []
    : chapterItems

  useEffect(() => setActive(0), [query, open])
  useEffect(() => {
    if (active >= items.length) setActive(Math.max(0, items.length - 1))
  }, [active, items.length])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => {
    setOpen(false)
    setQuery('')
    setIndexStatus((status) => status === 'loading' ? 'idle' : status)
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
    const opener = openerRef.current || triggerRef.current
    // Native dialog focus restoration can run after close(). Hand off once it
    // has settled, unless another modal has already taken ownership.
    requestAnimationFrame(() => {
      if (document.querySelector('dialog[open]')) return
      if (opener?.isConnected && !dialog?.contains(opener)) opener.focus({ preventScroll: true })
      else triggerRef.current?.focus({ preventScroll: true })
    })
  }

  const choose = (href: string) => {
    if (!href) return
    window.location.assign(href)
    close()
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((current) => items.length ? (current + 1) % items.length : 0)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((current) => items.length ? (current - 1 + items.length) % items.length : 0)
    } else if (event.key === 'Home' && items.length) {
      event.preventDefault()
      setActive(0)
    } else if (event.key === 'End' && items.length) {
      event.preventDefault()
      setActive(items.length - 1)
    } else if (event.key === 'Enter' && items[active]) {
      event.preventDefault()
      choose(items[active].href)
    }
  }

  return (
    <>
      <button ref={triggerRef} className="search-trigger" type="button" onClick={openSearch} aria-label="搜索全文 ⌘K" title="搜索全文，快捷键 Command 或 Control K" aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog" aria-expanded={open} aria-controls="site-search-dialog">
        <SearchIcon />
        <span className="search-trigger-label">搜索全文</span>
        <kbd className="search-trigger-kbd">⌘K</kbd>
      </button>

      <dialog
        ref={dialogRef}
        id="site-search-dialog"
        className="search-dialog"
        tabIndex={-1}
        aria-labelledby="search-dialog-title"
        onKeyDown={(event) => containDialogFocus(event.currentTarget, event)}
        onCancel={(event) => {
          event.preventDefault()
          close()
        }}
        onClose={close}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          const rect = event.currentTarget.getBoundingClientRect()
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
        }}
      >
        <div className="search-dialog-head">
          <h2 className="search-dialog-title" id="search-dialog-title">SEARCH / 全文搜索</h2>
          <button className="ab-icon-btn" type="button" onClick={close} aria-label="关闭搜索">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>

        <div className="search-input-row">
          <SearchIcon />
          <label className="sr-only" htmlFor="site-search-input">搜索章节标题、摘要与全文</label>
          <input
            id="site-search-input"
            ref={inputRef}
            className="search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="输入关键词，例如 tool_result"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="search-results-list"
            aria-activedescendant={items[active] ? `search-result-${active}` : undefined}
            aria-describedby="search-status"
            autoComplete="off"
            autoFocus
          />
        </div>

        <div id="search-status" className="sr-only" role="status" aria-live="polite">
          {indexStatus === 'loading' ? '正在加载全文索引' : indexStatus === 'error' ? '全文索引加载失败，可以重试或浏览章节' : trimmed ? `${items.length} 条结果` : `${items.length} 个章节`}
        </div>

        <div className="search-results" ref={listRef}>
          {indexStatus === 'loading' && (
            <div className="search-state" role="status">正在加载全文索引…{!trimmed && ' 你仍可以直接打开下面的章节。'}</div>
          )}
          {indexStatus === 'error' && (
            <div className="search-state search-error" role="alert">
              全文索引暂时不可用。检查网络后重试，或从 Build Map 进入章节。
              <br />
              <button className="ab-btn ab-btn--quiet" type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>重新加载索引</button>
            </div>
          )}
          {trimmed && indexStatus === 'ready' && items.length === 0 && (
            <div className="search-state" role="status">没有匹配“{trimmed}”的内容。试试更短的关键词或文件名。</div>
          )}
          <div id="search-results-list" role="listbox" aria-label="搜索结果" aria-busy={indexStatus === 'loading'}>
            {items.map((item, index) => (
              <a
                id={`search-result-${index}`}
                key={item.key}
                className="search-result"
                href={item.href}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={close}
              >
                <span className="search-result-title">{item.title}</span>
                {item.detail && <span className="search-result-detail">{item.detail}</span>}
              </a>
            ))}
          </div>
        </div>

        <div className="search-dialog-foot" aria-hidden="true"><span>↑↓ 循环选择</span><span>Home / End 首尾</span><span>↵ 打开</span><span>esc 关闭</span></div>
      </dialog>
    </>
  )
}
