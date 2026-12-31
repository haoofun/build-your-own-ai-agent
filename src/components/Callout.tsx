import type { ReactNode } from 'react'

interface Props {
  type?: 'info' | 'tip' | 'warning' | 'danger'
  title?: string
  children: ReactNode
}

const colors = {
  info:    { border: 'var(--ab-border-strong)', text: 'var(--ab-text-secondary)', titleColor: 'var(--ab-text-primary)' },
  tip:     { border: 'var(--ab-border-strong)', text: 'var(--ab-text-secondary)', titleColor: 'var(--ab-text-primary)' },
  warning: { border: 'var(--ab-status-warning)',       text: 'var(--ab-text-secondary)', titleColor: 'var(--ab-status-warning)' },
  danger:  { border: 'var(--danger)',        text: 'var(--ab-text-secondary)', titleColor: 'var(--danger)'  },
}

export default function Callout({ type = 'info', title, children }: Props) {
  const c = colors[type]
  return (
    <div style={{
      margin: '1rem 0',
      border: `1px solid ${c.border}`,
      borderLeftWidth: '3px',
      borderRadius: 'var(--radius-sm)',
      background: 'var(--ab-bg-subtle)',
      padding: '0.75rem 1rem',
      fontSize: 'var(--ab-text-md)',
      color: c.text,
    }}>
      {title && (
        <div style={{ fontWeight: 600, color: c.titleColor, marginBottom: '0.25rem' }}>
          {title}
        </div>
      )}
      {children}
    </div>
  )
}
