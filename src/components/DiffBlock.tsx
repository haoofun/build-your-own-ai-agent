import { useEffect, useRef, useState } from 'react'
import type { DiffLine } from '../data/lab'

interface Props {
  file: string
  anchor: string
  lines: DiffLine[]
}

function fallbackCopy(text: string) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand('copy')
  textarea.remove()
  if (!copied) throw new Error('Copy command was rejected')
}

async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Permission policy or platform clipboard failures still get the legacy
      // fallback before asking the reader to select code manually.
    }
  }
  fallbackCopy(text)
}

export default function DiffBlock({ file, anchor, lines }: Props) {
  const [wrapped, setWrapped] = useState(false)
  const [feedback, setFeedback] = useState('')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    const text = lines.map((line) => `${line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}${line.text}`).join('\n')
    try {
      await copyText(text)
      setFeedback('差异已复制')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setFeedback(''), 1800)
    } catch {
      window.clearTimeout(timer.current)
      setFeedback('自动复制失败，请在代码区手动选择文本。')
    }
  }

  return (
    <div className="ab-code">
      <div className="ab-code__head">
        <span>{file} · {anchor}</span>
        <div className="ab-code__actions">
          <button type="button" aria-label={wrapped ? '关闭代码自动换行' : '开启代码自动换行'} aria-pressed={wrapped} onClick={() => setWrapped((value) => !value)}>{wrapped ? '↩' : '↔'}</button>
          <button type="button" aria-label="复制聚焦差异" onClick={copy}>⧉</button>
        </div>
      </div>
      <pre className={wrapped ? 'is-wrapped' : undefined} tabIndex={0} aria-label={`${file} 的聚焦差异，可键盘滚动`}><code>{lines.map((line, index) => (
        <span key={`${index}-${line.text}`} className={`ab-diff-line ab-diff-${line.type}`}>
          <span className="ab-diff-line__prefix" aria-hidden="true">{line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}</span>
          <span className="ab-diff-line__text"><span className="sr-only">{line.type === 'added' ? '新增：' : line.type === 'removed' ? '删除：' : '上下文：'}</span>{line.text || ' '}</span>
        </span>
      ))}</code></pre>
      {feedback && <p className="ab-code__feedback" role={feedback.includes('失败') ? 'alert' : 'status'}>{feedback}</p>}
    </div>
  )
}
