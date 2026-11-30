import { useMemo, useState } from 'react'
import type { AppConfig, CheckDef, DeviceChecks, DeviceConfig, DeviceStatus, ExecResult } from '../../shared/types'
import { api, stateLabel } from './api'
import CheckList, { applicableChecks, overall, summaryText } from './CheckList'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  checkResults: Record<string, DeviceChecks>
  onOpen(id: string): void
  onSettings(): void
  onChecks(): void
}

interface BulkResult {
  device: DeviceConfig
  result?: ExecResult
}

export default function Dashboard(props: Props): React.JSX.Element {
  const { config, statuses, checkResults, onOpen, onSettings, onChecks } = props
  const [filter, setFilter] = useState('')
  const [group, setGroup] = useState('')
  const [failedOnly, setFailedOnly] = useState(false)
  const [runningChecks, setRunningChecks] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkButton, setBulkButton] = useState('')
  const [bulk, setBulk] = useState<{ runId: string; title: string; rows: BulkResult[] } | null>(null)

  const groups = useMemo(
    () => [...new Set(config.devices.map((d) => d.group).filter((g): g is string => !!g))].sort(),
    [config.devices]
  )

  const devices = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return config.devices
      .filter((d) => !group || d.group === group)
      .filter((d) => !q || `${d.name} ${d.host}`.toLowerCase().includes(q))
      .filter((d) => !failedOnly || overall(applicableChecks(config.checks, d), checkResults[d.id]) === 'fail')
      .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || a.name.localeCompare(b.name, undefined, { numeric: true }))
  }, [config.devices, config.checks, filter, group, failedOnly, checkResults])

  const failing = config.devices.filter(
    (d) => overall(applicableChecks(config.checks, d), checkResults[d.id]) === 'fail'
  ).length

  const runChecks = async (): Promise<void> => {
    setRunningChecks(true)
    try {
      if (selected.size > 0) await Promise.all([...selected].map((id) => api.runChecks(id)))
      else await api.runChecks()
    } finally {
      setRunningChecks(false)
    }
  }

  const execButtons = config.buttons.filter((b) => b.target === 'exec')

  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const selectOnline = (): void =>
    setSelected(new Set(devices.filter((d) => statuses[d.id]?.state === 'online').map((d) => d.id)))

  const runBulk = async (): Promise<void> => {
    const button = execButtons.find((b) => b.id === bulkButton)
    if (!button || selected.size === 0) return
    const targets = config.devices.filter((d) => selected.has(d.id))
    if (button.confirm && !confirm(`Run "${button.label}" on ${targets.length} device(s)?`)) return
    const runId = crypto.randomUUID()
    setBulk({ runId, title: button.label, rows: targets.map((device) => ({ device })) })
    await Promise.all(
      targets.map(async (device, i) => {
        const result = await api.exec(device.id, button.command, button.sudo)
        setBulk((prev) =>
          prev?.runId === runId
            ? { ...prev, rows: prev.rows.map((r, j) => (j === i ? { device, result } : r)) }
            : prev
        )
      })
    )
  }

  if (config.devices.length === 0) {
    return (
      <div className="empty">
        <h2>No Jetsons yet</h2>
        <p>Add your devices (name, IP, user, SSH key) in Settings.</p>
        <button className="primary" onClick={onSettings}>
          Open Settings
        </button>
      </div>
    )
  }

  return (
    <div className="dashboard">
      <div className="toolbar">
        <button
          className="primary"
          disabled={runningChecks || config.checks.length === 0}
          title={config.checks.length === 0 ? 'Define checks on the Checks page first' : undefined}
          onClick={() => void runChecks()}
        >
          {runningChecks ? 'Checking…' : selected.size > 0 ? `Run checks on ${selected.size} selected` : 'Run checks'}
        </button>
        {config.checks.length === 0 && (
          <button className="link" onClick={onChecks}>
            Define checks
          </button>
        )}
        <label className="inline">
          <input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} />
          Failed only {failing > 0 && <span className="badge error">{failing}</span>}
        </label>
        <input placeholder="Filter by name or IP…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {groups.length > 0 && (
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        )}
        <div className="spacer" />
        <span className="muted">{selected.size} selected</span>
        <button onClick={selectOnline}>Select online</button>
        <button onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
          Clear
        </button>
        <select value={bulkButton} onChange={(e) => setBulkButton(e.target.value)}>
          <option value="">Run action…</option>
          {execButtons.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
        <button className="primary" disabled={!bulkButton || selected.size === 0} onClick={() => void runBulk()}>
          Run on selected
        </button>
      </div>

      <div className="grid">
        {devices.map((d) => (
          <DeviceCard
            key={d.id}
            device={d}
            status={statuses[d.id]}
            checks={applicableChecks(config.checks, d)}
            results={checkResults[d.id]}
            selected={selected.has(d.id)}
            onToggle={() => toggle(d.id)}
            onOpen={() => onOpen(d.id)}
          />
        ))}
      </div>

      {bulk && (
        <div className="modal-backdrop" onClick={() => setBulk(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{bulk.title}</h3>
              <button onClick={() => setBulk(null)}>Close</button>
            </div>
            <div className="modal-body">
              {bulk.rows.map(({ device, result }) => (
                <details key={device.id} open={!!result && result.code !== 0}>
                  <summary>
                    <span className={`badge ${!result ? 'connecting' : result.code === 0 ? 'online' : 'error'}`}>
                      {!result ? 'running' : result.code === 0 ? 'ok' : (result.error ?? `exit ${result.code}`)}
                    </span>{' '}
                    {device.name} <span className="muted">{device.host}</span>
                  </summary>
                  {result && <pre className="output">{result.stdout + result.stderr || '(no output)'}</pre>}
                </details>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function DeviceCard(props: {
  device: DeviceConfig
  status?: DeviceStatus
  checks: CheckDef[]
  results?: DeviceChecks
  selected: boolean
  onToggle(): void
  onOpen(): void
}): React.JSX.Element {
  const { device, status, checks, results, selected, onToggle, onOpen } = props
  const state = status?.state ?? 'offline'
  const verdict = overall(checks, results)

  return (
    <div className={`card ${state} verdict-${verdict} ${selected ? 'selected' : ''}`} onClick={onOpen}>
      <div className="card-head">
        <input
          type="checkbox"
          checked={selected}
          onClick={(e) => e.stopPropagation()}
          onChange={onToggle}
          title="Select for bulk actions"
        />
        <div className="card-title">
          <div className="name">{device.name}</div>
          <div className="muted small">
            {device.host}
            {device.group ? ` · ${device.group}` : ''}
          </div>
        </div>
        <span className={`badge ${state}`}>{stateLabel(status)}</span>
      </div>
      {state !== 'online' && status?.error && <div className="card-error small">{status.error}</div>}
      <div className="card-summary small">
        <span className={`verdict ${verdict}`}>{summaryText(checks, results)}</span>
        {results?.lastRun && <span className="muted">{new Date(results.lastRun).toLocaleTimeString()}</span>}
      </div>
      <CheckList checks={checks} results={results} />
    </div>
  )
}

