import type { RunData } from '../data/lab'

const PROVENANCE = {
  expected: { badge: 'EXPECTED · 行为预期', className: 'ab-badge--primary', output: 'EXPECTED OUTPUT / 本机运行应观察到的行为' },
  simulated: { badge: 'SIMULATED · 教学回放', className: 'ab-badge--warning', output: 'SIMULATED TRANSCRIPT / 不是本机实测' },
  observed: { badge: 'OBSERVED · 实测记录', className: 'ab-badge--success', output: 'OBSERVED OUTPUT / 已记录的执行输出' },
} as const

export default function RunPanel({ id, command, provenance, expectedOutput, observedOutput, environment, executedAt, note, instanceId }: RunData & { instanceId?: string }) {
  const meta = PROVENANCE[provenance]
  const output = provenance === 'observed' ? observedOutput : expectedOutput
  const domId = instanceId ?? id
  return (
    <section className="ab-run" id={`run-${domId}`} data-provenance={provenance} aria-labelledby={`run-${domId}-title`}>
      <div className="ab-run__head">
        <h3 className="ab-run__title" id={`run-${domId}-title`}>RUN / {id}</h3>
        <span className={`ab-badge ${meta.className}`}>{meta.badge}</span>
      </div>
      <code className="ab-run__command"><span className="sr-only">运行命令：</span>$ {command}</code>
      <p className="ab-run__output-label">{meta.output}</p>
      <pre className="ab-run__output" tabIndex={0} aria-label={`${meta.output}，可键盘滚动`}>{output ?? '没有输出记录。'}</pre>
      <div className="ab-run__meta">
        {environment && <span>ENV → {environment}</span>}
        {executedAt && <span>EXECUTED AT → {executedAt}</span>}
        {note && <span>{note}</span>}
      </div>
    </section>
  )
}
