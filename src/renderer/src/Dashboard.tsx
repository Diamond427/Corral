import { useEffect, useMemo, useState } from 'react'
import { deviceChecks, deviceCores, indexChecks, leaves, programOf, uniqueLeaves, verdictOf } from '../../shared/checkTree'
import type { AppConfig, CheckResult, DeviceChecks, DeviceConfig, DeviceStatus } from '../../shared/types'
import { stateLabel } from './api'
import Fab from './Fab'
import { overall, summaryText } from './CheckList'
import { Hint } from './verbose'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  checkResults: Record<string, DeviceChecks>
  onOpen(id: string): void
  onAdd(): void
  onEdit(id: string): void
  onRemove(id: string): void
}

interface Menu {
  deviceId: string
  x: number
  y: number
}

/** A filter choice remembered in localStorage, so it survives leaving the page and restarting. */
function useStoredFilter(key: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? '')
  const set = (v: string): void => {
    setValue(v)
    localStorage.setItem(key, v)
  }
  return [value, set]
}

export default function Dashboard(props: Props): React.JSX.Element {
  const { config, statuses, checkResults, onOpen, onAdd, onEdit, onRemove } = props
  const [storedGroup, setGroup] = useStoredFilter('jm.dashboardGroup')
  const [storedProgram, setProgram] = useStoredFilter('jm.dashboardProgram')
  const [menu, setMenu] = useState<Menu | null>(null)

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const groups = useMemo(
    () => [...new Set(config.devices.map((d) => d.group).filter((g): g is string => !!g))].sort(),
    [config.devices]
  )
  // A remembered program or group that no longer exists filters nothing.
  const group = groups.includes(storedGroup) ? storedGroup : ''
  const program = storedProgram === '-' || config.programs.some((p) => p.id === storedProgram) ? storedProgram : ''

  const devices = useMemo(
    () =>
      config.devices
        .filter((d) => !group || d.group === group)
        .filter((d) => !program || (program === '-' ? !programOf(config, d) : d.programId === program))
        .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || a.name.localeCompare(b.name, undefined, { numeric: true })),
    [config, group, program]
  )

  const addButton = (
    <Fab label="Add a device" onClick={onAdd} />
  )

  if (config.devices.length === 0) {
    return (
      <div className="empty">
        <h2>No devices yet</h2>
        <Hint>
          <p>Press the + button to add your first device.</p>
        </Hint>
        {addButton}
      </div>
    )
  }

  const choose = (action: (id: string) => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    if (menu) action(menu.deviceId)
    setMenu(null)
  }

  return (
    <div className="dashboard">
      <div className="settings-bar">
        <h2>Dashboard</h2>
        <div className="spacer" />
        <div className="toolbar">
          {config.programs.length > 0 && (
            <select value={program} onChange={(e) => setProgram(e.target.value)}>
              <option value="">All programs</option>
              {config.programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="-">No program</option>
            </select>
          )}
          {groups.length > 0 && (
            <select value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">All groups</option>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="grid">
        {devices.map((d) => (
          <DeviceCard
            key={d.id}
            device={d}
            status={statuses[d.id]}
            config={config}
            results={checkResults[d.id]}
            onOpen={() => onOpen(d.id)}
            onMenu={(x, y) => setMenu({ deviceId: d.id, x, y })}
          />
        ))}
      </div>

      {menu && (
        <div
          className="context-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 120) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button onClick={choose(onOpen)}>Open</button>
          <button onClick={choose(onEdit)}>Edit device…</button>
          <button className="danger" onClick={choose(onRemove)}>
            Remove device
          </button>
        </div>
      )}

      {addButton}
    </div>
  )
}

const ICON: Record<string, string> = { pass: '✓', fail: '✗', running: '…', none: '–' }

function DeviceCard(props: {
  device: DeviceConfig
  status?: DeviceStatus
  config: AppConfig
  results?: DeviceChecks
  onOpen(): void
  onMenu(x: number, y: number): void
}): React.JSX.Element {
  const { device, status, config, results, onOpen, onMenu } = props
  const state = status?.state ?? 'offline'
  const verdict = overall(config, device, results)
  const program = programOf(config, device)
  const failing = failingChecks(config, device, results)
  const hasChecks = deviceCores(config, device).length > 0

  return (
    <div
      className={`card verdict-${verdict}`}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
      title={results?.lastRun ? `Last checked ${new Date(results.lastRun).toLocaleString()}` : undefined}
    >
      <div className="card-head">
        <span className="name">{device.name}</span>
        <span className={`small card-program ${program ? 'program-name' : 'muted'}`}>
          {program ? program.name : 'No program'}
        </span>
        <span className={`dot ${state}`} title={stateLabel(status)} />
      </div>
      <div className={`card-line small verdict ${verdict}`}>
        {program && hasChecks && <span className="check-icon">{ICON[verdict]}</span>}
        <span className="card-line-text">
          {program ? summaryText(config, device, results) : '\u00a0'}
          {failing.length > 0 && <span className="muted"> · {failing.join(', ')}</span>}
        </span>
      </div>
    </div>
  )
}

function failingChecks(config: AppConfig, device: DeviceConfig, results?: DeviceChecks): string[] {
  const byId = new Map<string, CheckResult>(results?.results.map((r) => [r.checkId, r]))
  const index = indexChecks(config.checks)
  return deviceChecks(config, device)
    .filter((c) => verdictOf(uniqueLeaves(leaves(c, index)).map((l) => l.core), byId) === 'fail')
    .map((c) => c.name)
}
