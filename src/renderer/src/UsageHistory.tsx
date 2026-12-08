import { useEffect, useState } from 'react'
import { paramsText } from '../../shared/actionTree'
import { indexChecks, reaches } from '../../shared/checkTree'
import type { AppConfig, DeviceConfig, UsageEntry, UsageHistory, UsageKind } from '../../shared/types'
import { HISTORY_LIMIT } from '../../shared/types'
import { api } from './api'
import { Hint } from './verbose'

const ICON: Record<UsageEntry['state'], string> = { pass: '✓', fail: '✗', error: '!', stopped: '■' }
const STATE_LABEL: Record<UsageEntry['state'], string> = { pass: 'Passed', fail: 'Failed', error: 'Error', stopped: 'Stopped' }

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

function When({ at, now }: { at: number; now: number }): React.JSX.Element {
  return (
    <span className="nowrap" title={new Date(at).toLocaleString()}>
      {ago(at, now)}
    </span>
  )
}

function Result({ entry }: { entry: UsageEntry }): React.JSX.Element {
  return (
    <span className={`usage-state ${entry.state} nowrap`}>
      {ICON[entry.state]} {STATE_LABEL[entry.state]}
    </span>
  )
}

/** Parameter values, the action a check ran in, and the failure message. */
function Detail({ entry: e }: { entry: UsageEntry }): React.JSX.Element {
  const params = e.params && Object.keys(e.params).length > 0 ? paramsText(e.params) : ''
  const parts = [params, e.via && `via ${e.via}`, e.message].filter(Boolean)
  return (
    <td className="usage-detail" title={parts.join('\n')}>
      {params && <span className="mono run-params">{params}</span>}
      {params && (e.via || e.message) && ' · '}
      {e.via && <span className="muted">via {e.via}</span>}
      {e.via && e.message && <span className="muted"> · </span>}
      {e.message}
    </td>
  )
}

const took = (e: UsageEntry): string => (e.tookMs === undefined ? '' : `${(e.tookMs / 1000).toFixed(1)}s`)

/** Devices that offer this check or action (via their program or because it is marked common). */
function assignedDevices(kind: UsageKind, id: string, config: AppConfig): DeviceConfig[] {
  const index = indexChecks(config.checks)
  const common =
    kind === 'action'
      ? !!(config.actions.find((a) => a.id === id)?.common || config.functions.find((f) => f.id === id)?.common)
      : !!config.checks.find((c) => c.id === id)?.common
  if (common) return config.devices
  return config.devices.filter((d) => {
    const program = config.programs.find((p) => p.id === d.programId)
    if (!program) return false
    return kind === 'action' ? program.actionIds.includes(id) : program.checkIds.some((c) => reaches(c, id, index))
  })
}

/** "Last used on each device" and the last runs of one check or action. */
export default function UsageHistoryView({ kind, id, config }: { kind: UsageKind; id: string; config: AppConfig }): React.JSX.Element {
  const [history, setHistory] = useState<UsageHistory | null>(null)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const load = (): void => void api.getHistory(kind, id).then(setHistory)
    load()
    const off = api.onHistory((k, changed) => k === kind && changed === id && load())
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      off()
      clearInterval(tick)
    }
  }, [kind, id])

  if (!history) return <div className="muted small">Loading…</div>

  const names = new Map(config.devices.map((d) => [d.id, d.name]))
  const used = new Set(history.lastByDevice.map((e) => e.deviceId))
  const never = assignedDevices(kind, id, config).filter((d) => !used.has(d.id))
  const deviceName = (e: UsageEntry): string => names.get(e.deviceId) ?? `${e.device} (removed)`
  const what = kind === 'check' ? 'check' : 'action'

  return (
    <div className="usage">
      <Hint>
        <p className="muted small">
          {kind === 'check' ? (
            <>
              Every run of this check is recorded, from <b>Run checks</b> and from actions that include it.
            </>
          ) : (
            <>Every run of this action from a device screen is recorded.</>
          )}{' '}
          The last {HISTORY_LIMIT} runs are kept, plus the latest run on each device. Devices whose program has this {what}{' '}
          but never ran it show "Never". History is saved in <code>history.json</code> in the config folder.
        </p>
      </Hint>

      <h4 className="dialog-section">Last used on each device</h4>
      {history.lastByDevice.length === 0 && never.length === 0 ? (
        <div className="muted small">Not used on any device yet.</div>
      ) : (
        <table className="table usage-table">
          <thead>
            <tr>
              <th>Device</th>
              <th>Last used</th>
              <th>Result</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {history.lastByDevice.map((e) => (
              <tr key={e.deviceId}>
                <td className="nowrap">
                  <b>{deviceName(e)}</b>
                </td>
                <td>
                  <When at={e.at} now={now} />
                </td>
                <td>
                  <Result entry={e} />
                </td>
                <Detail entry={e} />
              </tr>
            ))}
            {never.map((d) => (
              <tr key={d.id}>
                <td className="nowrap">
                  <b>{d.name}</b>
                </td>
                <td className="muted">Never</td>
                <td />
                <td />
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h4 className="dialog-section">
        Recent runs <span className="muted small">(last {HISTORY_LIMIT})</span>
      </h4>
      {history.recent.length === 0 ? (
        <div className="muted small">No runs yet.</div>
      ) : (
        <table className="table usage-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Device</th>
              <th>Result</th>
              <th>Took</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {history.recent.map((e, i) => (
              <tr key={`${e.at}-${e.deviceId}-${i}`}>
                <td className="nowrap" title={new Date(e.at).toLocaleString()}>
                  {new Date(e.at).toLocaleString()}
                </td>
                <td className="nowrap">{deviceName(e)}</td>
                <td>
                  <Result entry={e} />
                </td>
                <td className="nowrap muted">{took(e)}</td>
                <Detail entry={e} />
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export type DialogTab = 'edit' | 'history'
const TABS: [DialogTab, string][] = [
  ['edit', 'Edit'],
  ['history', 'History']
]

/** Tab switch shown in a dialog header; by default Edit / History, for an existing check or action. */
export function DialogTabs<T extends string = DialogTab>({
  value,
  onChange,
  tabs = TABS as [T, string][]
}: {
  value: T
  onChange(tab: NoInfer<T>): void
  tabs?: [NoInfer<T>, string][]
}): React.JSX.Element {
  return (
    <div className="dialog-tabs" role="tablist">
      {tabs.map(([tab, label]) => (
        <button key={tab} role="tab" className={value === tab ? 'active' : ''} onClick={() => onChange(tab)}>
          {label}
        </button>
      ))}
    </div>
  )
}
