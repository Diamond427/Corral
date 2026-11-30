import { useCallback, useEffect, useState } from 'react'
import type { AppConfig, DeviceChecks, DeviceStatus, VaultState } from '../../shared/types'
import { api } from './api'
import ChecksPage from './ChecksPage'
import Dashboard from './Dashboard'
import DeviceView from './DeviceView'
import LockScreen from './LockScreen'
import ProgramsPage from './ProgramsPage'
import Settings from './Settings'

type View =
  | { kind: 'dashboard' }
  | { kind: 'device'; id: string }
  | { kind: 'programs' }
  | { kind: 'checks' }
  | { kind: 'settings' }

export default function App(): React.JSX.Element {
  const [vault, setVault] = useState<VaultState | null>(null)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [statuses, setStatuses] = useState<Record<string, DeviceStatus>>({})
  const [checkResults, setCheckResults] = useState<Record<string, DeviceChecks>>({})
  const [view, setView] = useState<View>({ kind: 'dashboard' })

  const refreshVault = useCallback(() => void api.vaultState().then(setVault), [])

  useEffect(refreshVault, [refreshVault])

  useEffect(() => {
    if (!vault?.unlocked) return
    void api.getConfig().then(setConfig)
    void api.getStatuses().then((list) => setStatuses(Object.fromEntries(list.map((s) => [s.id, s]))))
    void api.getCheckResults().then((list) => setCheckResults(Object.fromEntries(list.map((c) => [c.deviceId, c]))))
    const offStatus = api.onStatus((s) => setStatuses((prev) => ({ ...prev, [s.id]: s })))
    const offChecks = api.onCheckResults((c) => setCheckResults((prev) => ({ ...prev, [c.deviceId]: c })))
    return () => {
      offStatus()
      offChecks()
    }
  }, [vault?.unlocked])

  const save = useCallback(async (next: AppConfig) => {
    const saved = await api.saveConfig(next)
    setConfig(saved)
    const ids = new Set(saved.devices.map((d) => d.id))
    setStatuses((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))))
  }, [])

  const lock = async (): Promise<void> => {
    await api.lockVault()
    setConfig(null)
    setStatuses({})
    setCheckResults({})
    setView({ kind: 'dashboard' })
    refreshVault()
  }

  if (!vault) return <div className="loading">Loading…</div>
  if (!vault.unlocked) return <LockScreen exists={vault.exists} onUnlocked={refreshVault} onReset={refreshVault} />
  if (!config) return <div className="loading">Loading…</div>

  const device = view.kind === 'device' ? config.devices.find((d) => d.id === view.id) : undefined
  const online = config.devices.filter((d) => statuses[d.id]?.state === 'online').length

  return (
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
        {view.kind === 'dashboard' && (
          <Dashboard
            config={config}
            statuses={statuses}
            checkResults={checkResults}
            onPrograms={() => setView({ kind: 'programs' })}
            onOpen={(id) => setView({ kind: 'device', id })}
            onSettings={() => setView({ kind: 'settings' })}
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
            onBack={() => setView({ kind: 'dashboard' })}
          />
        )}
      </main>
    </div>
  )
}
