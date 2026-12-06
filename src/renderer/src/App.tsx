import { useCallback, useEffect, useState } from 'react'
import { programOf } from '../../shared/checkTree'
import type { ActionRun, AppConfig, DeviceChecks, DeviceStatus, VaultState } from '../../shared/types'
import ActionsPage from './ActionsPage'
import { api } from './api'
import ChecksPage from './ChecksPage'
import Dashboard from './Dashboard'
import DeviceDialog from './DeviceDialog'
import DeviceView from './DeviceView'
import { ActionsIcon, ChecksIcon, DashboardIcon, LockIcon, ProgramsIcon, SettingsIcon } from './icons'
import LockScreen from './LockScreen'
import ProgramsPage from './ProgramsPage'
import Settings from './Settings'
import TitleBar from './TitleBar'
import { VerboseContext } from './verbose'

type Page = 'dashboard' | 'programs' | 'checks' | 'actions' | 'settings'

/** Pages marked expert are shown in expert mode only. */
const NAV: { page: Page; label: string; icon: React.ReactNode; expert?: boolean }[] = [
  { page: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { page: 'programs', label: 'Programs', icon: <ProgramsIcon />, expert: true },
  { page: 'checks', label: 'Checks', icon: <ChecksIcon />, expert: true },
  { page: 'actions', label: 'Actions', icon: <ActionsIcon />, expert: true }
]

export default function App(): React.JSX.Element {
  const [vault, setVault] = useState<VaultState | null>(null)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [statuses, setStatuses] = useState<Record<string, DeviceStatus>>({})
  const [checkResults, setCheckResults] = useState<Record<string, DeviceChecks>>({})
  const [actionRuns, setActionRuns] = useState<Record<string, ActionRun>>({})
  /** The page shown on the home tab. */
  const [page, setPage] = useState<Page>('dashboard')
  /** Device ids open as tabs, in tab order. */
  const [tabs, setTabs] = useState<string[]>([])
  /** The device tab shown; null: the home tab. */
  const [activeTab, setActiveTab] = useState<string | null>(null)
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

  const deviceIds = config?.devices.map((d) => d.id).join(',')
  useEffect(() => {
    if (deviceIds === undefined) return
    const ids = new Set(deviceIds.split(','))
    setTabs((prev) => (prev.every((id) => ids.has(id)) ? prev : prev.filter((id) => ids.has(id))))
    setActiveTab((t) => (t !== null && !ids.has(t) ? null : t))
  }, [deviceIds])

  const openTab = (id: string): void => {
    setTabs((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setActiveTab(id)
  }

  const closeTab = (id: string): void => {
    const i = tabs.indexOf(id)
    const rest = tabs.filter((t) => t !== id)
    setTabs(rest)
    if (activeTab === id) setActiveTab(rest[Math.min(i, rest.length - 1)] ?? null)
  }

  const showPage = (p: Page): void => {
    setPage(p)
    setActiveTab(null)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.key !== 'Tab' || tabs.length === 0) return
      const dialogOpen = [...document.querySelectorAll('.modal-backdrop')].some((m) => m.getClientRects().length > 0)
      if (dialogOpen) return
      e.preventDefault()
      e.stopPropagation()
      const order = [null, ...tabs]
      const i = order.indexOf(activeTab)
      setActiveTab(order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length])
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [tabs, activeTab])

  useEffect(() => {
    if (!activeTab) return
    const reveal = (): void => document.querySelector('.device-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [activeTab])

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
    setTabs([])
    setActiveTab(null)
    setPage('dashboard')
    refreshVault()
  }

  if (!vault || !vault.unlocked || !config) {
    return (
      <div className="app">
        <TitleBar />
        {vault && !vault.unlocked ? (
          <LockScreen exists={vault.exists} onUnlocked={refreshVault} onReset={refreshVault} />
        ) : (
          <div className="loading">Loading…</div>
        )}
      </div>
    )
  }

  const openDevices = tabs.map((id) => config.devices.find((d) => d.id === id)).filter((d) => !!d)
  const online = config.devices.filter((d) => statuses[d.id]?.state === 'online').length
  const nav = NAV.filter((n) => config.expertMode || !n.expert)
  const shown: Page = page === 'settings' || nav.some((n) => n.page === page) ? page : 'dashboard'

  return (
    <VerboseContext.Provider value={config.verbose}>
      <div className="app">
        <TitleBar
          tabs={openDevices.map((d) => ({
            id: d.id,
            name: d.name,
            host: d.host,
            program: programOf(config, d)?.name,
            state: statuses[d.id]?.state ?? 'offline'
          }))}
          activeTab={activeTab}
          online={online}
          offline={config.devices.length - online}
          onHome={() => setActiveTab(null)}
          onSelect={setActiveTab}
          onClose={closeTab}
        />
        <div className="home" hidden={activeTab !== null}>
          <aside className="sidebar">
            <nav>
              {nav.map((n) => (
                <button key={n.page} className={shown === n.page ? 'active' : ''} title={n.label} onClick={() => showPage(n.page)}>
                  {n.icon}
                  <span>{n.label}</span>
                </button>
              ))}
            </nav>
            <nav>
              <button className={shown === 'settings' ? 'active' : ''} title="Settings" onClick={() => showPage('settings')}>
                <SettingsIcon />
                <span>Settings</span>
              </button>
              <button onClick={() => void lock()} title="Lock: disconnect all devices and require the master password">
                <LockIcon />
                <span>Lock</span>
              </button>
            </nav>
          </aside>
          <main>
            {shown === 'settings' && <Settings config={config} onSave={save} />}
            {shown === 'programs' && <ProgramsPage config={config} onSave={save} onChecks={() => showPage('checks')} />}
            {shown === 'checks' && <ChecksPage config={config} statuses={statuses} onSave={save} />}
            {shown === 'actions' && <ActionsPage config={config} statuses={statuses} onSave={save} />}
            {shown === 'dashboard' && (
              <Dashboard
                config={config}
                statuses={statuses}
                checkResults={checkResults}
                onOpen={openTab}
                onAdd={() => setDialog('')}
                onEdit={(id) => setDialog(id)}
                onRemove={(id) => void removeDevice(id)}
              />
            )}
          </main>
        </div>
        {openDevices.length > 0 && (
          <div className="devices" hidden={activeTab === null}>
            {openDevices.map((device) => (
              <DeviceView
                key={device.id}
                active={device.id === activeTab}
                device={{ ...device, username: device.username || config.defaultUsername }}
                status={statuses[device.id]}
                buttons={config.buttons}
                config={config}
                statuses={statuses}
                onSave={save}
                checkResults={checkResults[device.id]}
                actionRun={actionRuns[device.id]}
              />
            ))}
          </div>
        )}
        {dialog !== null && (
          <DeviceDialog
            key={dialog}
            config={config}
            device={config.devices.find((d) => d.id === dialog)}
            onSave={save}
            onClose={() => setDialog(null)}
            onRemoved={() => showPage('dashboard')}
          />
        )}
      </div>
    </VerboseContext.Provider>
  )
}
