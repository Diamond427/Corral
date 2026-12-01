import { useCallback, useEffect, useState } from 'react'
import type { ActionRun, AppConfig, DeviceChecks, DeviceStatus, VaultState } from '../../shared/types'
import ActionsPage from './ActionsPage'
import { api } from './api'
import ChecksPage from './ChecksPage'
import Dashboard from './Dashboard'
import DeviceDialog from './DeviceDialog'
import DeviceView from './DeviceView'
import LockScreen from './LockScreen'
import ProgramsPage from './ProgramsPage'
import Settings from './Settings'
import { VerboseContext } from './verbose'

type View =
  | { kind: 'dashboard' }
  | { kind: 'device'; id: string }
  | { kind: 'programs' }
  | { kind: 'checks' }
  | { kind: 'actions' }
  | { kind: 'settings' }

export default function App(): React.JSX.Element {
  const [vault, setVault] = useState<VaultState | null>(null)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [statuses, setStatuses] = useState<Record<string, DeviceStatus>>({})
  const [checkResults, setCheckResults] = useState<Record<string, DeviceChecks>>({})
  const [actionRuns, setActionRuns] = useState<Record<string, ActionRun>>({})
  const [view, setView] = useState<View>({ kind: 'dashboard' })
  /** null: closed; '': adding a new device; otherwise the id of the device being edited. */
  const [dialog, setDialog] = useState<string | null>(null)

  const refreshVault = useCallback(() => void api.vaultState().then(setVault), [])

  useEffect(refreshVault, [refreshVault])

  useEffect(() => {
    if (!vault?.unlocked) return
    void api.getConfig().then(setConfig)
    void api.getStatuses().then((list) => setStatuses(Object.fromEntries(list.map((s) => [s.id, s]))))
    void api.getCheckResults().then((list) => setCheckResults(Object.fromEntries(list.map((c) => [c.deviceId, c]))))
    const offStatus = api.onStatus((s) => setStatuses((prev) => ({ ...prev, [s.id]: s })))
    const offChecks = api.onCheckResults((c) => setCheckResults((prev) => ({ ...prev, [c.deviceId]: c })))
    void api.getActionRuns().then((list) => setActionRuns(Object.fromEntries(list.map((r) => [r.deviceId, r]))))
    const offActions = api.onActionRun((r) => setActionRuns((prev) => ({ ...prev, [r.deviceId]: r })))
    return () => {
      offStatus()
      offChecks()
      offActions()
    }
  }, [vault?.unlocked])

  const save = useCallback(async (next: AppConfig) => {
    const saved = await api.saveConfig(next)
    setConfig(saved)
    const ids = new Set(saved.devices.map((d) => d.id))
    setStatuses((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))))
  }, [])

  const removeDevice = async (id: string): Promise<void> => {
    const d = config?.devices.find((x) => x.id === id)
    if (!config || !d || !confirm(`Remove ${d.host}? Its stored password is deleted too.`)) return
    try {
      await save({ ...config, devices: config.devices.filter((x) => x.id !== id) })
    } catch (err) {
      alert((err as Error).message)
    }
  }

  const lock = async (): Promise<void> => {
    await api.lockVault()
    setConfig(null)
    setStatuses({})
    setCheckResults({})
    setActionRuns({})
    setView({ kind: 'dashboard' })
    refreshVault()
  }

  if (!vault) return <div className="loading">Loading…</div>
  if (!vault.unlocked) return <LockScreen exists={vault.exists} onUnlocked={refreshVault} onReset={refreshVault} />
  if (!config) return <div className="loading">Loading…</div>

  const device = view.kind === 'device' ? config.devices.find((d) => d.id === view.id) : undefined
  const online = config.devices.filter((d) => statuses[d.id]?.state === 'online').length

  return (
    <VerboseContext.Provider value={config.verbose}>
      <div className="app">
        <header className="topbar">
          <div className="brand">Jetson Manager</div>
          <nav>
            <button
              className={view.kind === 'dashboard' || view.kind === 'device' ? 'active' : ''}
              onClick={() => setView({ kind: 'dashboard' })}
            >
              Dashboard
            </button>
            <button className={view.kind === 'programs' ? 'active' : ''} onClick={() => setView({ kind: 'programs' })}>
              Programs
            </button>
            <button className={view.kind === 'checks' ? 'active' : ''} onClick={() => setView({ kind: 'checks' })}>
              Checks
            </button>
            <button className={view.kind === 'actions' ? 'active' : ''} onClick={() => setView({ kind: 'actions' })}>
              Actions
            </button>
            <button className={view.kind === 'settings' ? 'active' : ''} onClick={() => setView({ kind: 'settings' })}>
              Settings
            </button>
          </nav>
          <div className="summary">
            <span className="dot online" /> {online} online
            <span className="sep" />
            <span className="dot offline" /> {config.devices.length - online} not online
          </div>
          <button onClick={() => void lock()} title="Disconnect all devices and require the master password">
            Lock
          </button>
        </header>
        <main>
          {view.kind === 'settings' && <Settings config={config} onSave={save} />}
          {view.kind === 'programs' && (
            <ProgramsPage config={config} onSave={save} onChecks={() => setView({ kind: 'checks' })} />
          )}
          {view.kind === 'checks' && <ChecksPage config={config} statuses={statuses} onSave={save} />}
          {view.kind === 'actions' && <ActionsPage config={config} onSave={save} />}
          {view.kind === 'dashboard' && (
            <Dashboard
              config={config}
              statuses={statuses}
              checkResults={checkResults}
              onOpen={(id) => setView({ kind: 'device', id })}
              onAdd={() => setDialog('')}
              onEdit={(id) => setDialog(id)}
              onRemove={(id) => void removeDevice(id)}
            />
          )}
          {device && (
            <DeviceView
              key={device.id}
              device={{ ...device, username: device.username || config.defaultUsername }}
              status={statuses[device.id]}
              buttons={config.buttons}
              source={config}
              checkResults={checkResults[device.id]}
              actionRun={actionRuns[device.id]}
              onBack={() => setView({ kind: 'dashboard' })}
            />
          )}
          {dialog !== null && (
            <DeviceDialog
              key={dialog}
              config={config}
              device={config.devices.find((d) => d.id === dialog)}
              onSave={save}
              onClose={() => setDialog(null)}
              onRemoved={() => setView({ kind: 'dashboard' })}
            />
          )}
        </main>
      </div>
    </VerboseContext.Provider>
  )
}
