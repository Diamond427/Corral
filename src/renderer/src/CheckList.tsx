import type { CheckDef, CheckResult, DeviceChecks, DeviceConfig } from '../../shared/types'

export function applicableChecks(checks: CheckDef[], device: DeviceConfig): CheckDef[] {
  return checks.filter((c) => c.enabled && (c.groups.length === 0 || (!!device.group && c.groups.includes(device.group))))
}

export type Overall = 'pass' | 'fail' | 'running' | 'none'

export function overall(checks: CheckDef[], results?: DeviceChecks): Overall {
  if (checks.length === 0) return 'none'
  const byId = new Map(results?.results.map((r) => [r.checkId, r]))
  const states = checks.map((c) => byId.get(c.id)?.state)
  if (states.some((s) => s === 'running')) return 'running'
  if (states.some((s) => s === 'fail' || s === 'error')) return 'fail'
  if (states.every((s) => s === 'pass')) return 'pass'
  return 'none'
}

export function summaryText(checks: CheckDef[], results?: DeviceChecks): string {
  if (checks.length === 0) return 'No checks'
  const byId = new Map(results?.results.map((r) => [r.checkId, r]))
  const done = checks.map((c) => byId.get(c.id)).filter((r): r is CheckResult => !!r && r.state !== 'running')
  if (checks.some((c) => byId.get(c.id)?.state === 'running')) return 'Checking…'
  if (done.length === 0) return 'Not run'
  return `${done.filter((r) => r.state === 'pass').length}/${checks.length} passed`
}

const ICON: Record<string, string> = { pass: '✓', fail: '✗', error: '!', running: '…' }

export default function CheckList(props: { checks: CheckDef[]; results?: DeviceChecks }): React.JSX.Element {
  const { checks, results } = props
  if (checks.length === 0) return <div className="muted small">No checks apply to this device.</div>
  const byId = new Map(results?.results.map((r) => [r.checkId, r]))
  return (
    <ul className="check-list">
      {checks.map((c) => {
        const r = byId.get(c.id)
        const state = r?.state ?? 'none'
        return (
          <li key={c.id} className={`check ${state}`} title={r?.actual ? `Actual: ${r.actual}` : undefined}>
            <span className="check-icon">{ICON[state] ?? '–'}</span>
            <span className="check-name">{c.name}</span>
            {r?.message && state !== 'running' && <span className="check-msg">{r.message}</span>}
          </li>
        )
      })}
    </ul>
  )
}
