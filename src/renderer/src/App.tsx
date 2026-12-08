import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { programOf } from '../../shared/checkTree'
import { isMockHost } from '../../shared/naming'
import type { ActionRun, AppConfig, DeviceChecks, DeviceStatus, VaultState } from '../../shared/types'
import ActionsPage from './ActionsPage'
import { api } from './api'
import ChecksPage from './ChecksPage'
import Dashboard from './Dashboard'
import DeviceDialog from './DeviceDialog'
import DeviceView from './DeviceView'
import { campaignSummary, selectedCampaign, useCampaigns, useSelectedCampaign } from './campaignState'
import CampaignsPage from './CampaignsPage'
import { ActionsIcon, CampaignsIcon, ChecksIcon, DashboardIcon, LockIcon, ProgramsIcon, SettingsIcon } from './icons'
import LockScreen from './LockScreen'
import ProgramsPage from './ProgramsPage'
import Settings from './Settings'
import TitleBar from './TitleBar'
import { VerboseContext } from './verbose'

type Page = 'dashboard' | 'campaigns' | 'programs' | 'checks' | 'actions' | 'settings'

/** Pages marked expert are shown in expert mode only. */
const NAV: { page: Page; label: string; icon: React.ReactNode; expert?: boolean }[] = [
  { page: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { page: 'campaigns', label: 'Campaigns', icon: <CampaignsIcon /> },
  { page: 'programs', label: 'Programs', icon: <ProgramsIcon />, expert: true },
  { page: 'checks', label: 'Checks', icon: <ChecksIcon />, expert: true },
  { page: 'actions', label: 'Actions', icon: <ActionsIcon />, expert: true }
]

/** Mock devices (127.x.x.x) are hidden everywhere while developer mode is off. */
const hiddenDevices = (config: AppConfig | null): AppConfig['devices'] =>
  config && !config.developerMode ? config.devices.filter((d) => isMockHost(d.host)) : []

/**
 * Seed from the URL hash when this window was opened by dragging a tab out
 * (`#home=0&tabs=…&active=…`). Only the first window keeps the home tab.
 */
function readTabSeed(): { tabs: string[]; active: string | null; home: boolean } {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  const home = params.get('home') !== '0'
  const tabs = (params.get('tabs') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const active = params.get('active')
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  if (tabs.length === 0) return { tabs: [], active: null, home }
  return { tabs, active: active && tabs.includes(active) ? active : tabs[0], home }
}

const tabSeed = readTabSeed()

export default function App(): React.JSX.Element {
  const [vault, setVault] = useState<VaultState | null>(null)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [statuses, setStatuses] = useState<Record<string, DeviceStatus>>({})
  const [checkResults, setCheckResults] = useState<Record<string, DeviceChecks>>({})
  const [actionRuns, setActionRuns] = useState<Record<string, ActionRun>>({})
  /** The page shown on the home tab (only in the window that has home). */
  const [page, setPage] = useState<Page>('dashboard')
  /** This window shows the home tab; false for windows opened by dragging a device tab out. */
  const hasHome = tabSeed.home
  /** Device ids open as tabs, in tab order. */
  const [tabs, setTabs] = useState<string[]>(() => tabSeed.tabs)
  /** The device tab shown; null: the home tab (home window only). */
  const [activeTab, setActiveTab] = useState<string | null>(() => tabSeed.active)
  /** null: closed; '': adding a new device; otherwise the id of the device being edited. */
  const [dialog, setDialog] = useState<string | null>(null)
  const [campaigns, setCampaigns] = useCampaigns(!!vault?.unlocked)
  const [campaignId, selectCampaign] = useSelectedCampaign()

  const refreshVault = useCallback(() => void api.vaultState().then(setVault), [])

  useEffect(refreshVault, [refreshVault])

  useEffect(() => {
    const offLocked = api.onLocked(() => {
      setConfig(null)
      setStatuses({})
      setCheckResults({})
      setActionRuns({})
      setTabs([])
      setActiveTab(null)
      setPage('dashboard')
      setDialog(null)
      refreshVault()
    })
    const offUnlocked = api.onUnlocked(() => refreshVault())
    return () => {
      offLocked()
      offUnlocked()
    }
  }, [refreshVault])

  useEffect(() => {
    if (!vault?.unlocked) return
    void api.getConfig().then(setConfig)
    void api.getStatuses().then((list) => setStatuses(Object.fromEntries(list.map((s) => [s.id, s]))))
    void api.getCheckResults().then((list) => setCheckResults(Object.fromEntries(list.map((c) => [c.deviceId, c]))))
    const offStatus = api.onStatus((s) => setStatuses((prev) => ({ ...prev, [s.id]: s })))
    const offChecks = api.onCheckResults((c) => setCheckResults((prev) => ({ ...prev, [c.deviceId]: c })))
    void api.getActionRuns().then((list) => setActionRuns(Object.fromEntries(list.map((r) => [r.deviceId, r]))))
    const offActions = api.onActionRun((r) => {
      if (!r.test) setActionRuns((prev) => ({ ...prev, [r.deviceId]: r }))
    })
    const offConfig = api.onConfig((saved) => {
      setConfig(saved)
      const ids = new Set(saved.devices.map((d) => d.id))
      setStatuses((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))))
      setTabs((prev) => prev.filter((id) => ids.has(id)))
      setActiveTab((t) => (t !== null && !ids.has(t) ? null : t))
    })
    const offAccept = api.onAcceptDeviceTab((id) => {
      setTabs((prev) => (prev.includes(id) ? prev : [...prev, id]))
      setActiveTab(id)
    })
    return () => {
      offStatus()
      offChecks()
      offActions()
      offConfig()
      offAccept()
    }
  }, [vault?.unlocked])

  const fullConfig = useRef(config)
  fullConfig.current = config
  // Pages get `view`, without hidden mock devices; a save puts those back, since no page could have removed them.
  const save = useCallback(async (next: AppConfig) => {
    const hidden = hiddenDevices(fullConfig.current).filter((h) => !next.devices.some((d) => d.id === h.id))
    const saved = await api.saveConfig({ ...next, devices: [...next.devices, ...hidden] })
    setConfig(saved)
    const ids = new Set(saved.devices.map((d) => d.id))
    setStatuses((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))))
  }, [])
  const view = useMemo(() => {
    if (!config) return null
    const hidden = new Set(hiddenDevices(config).map((d) => d.id))
    return hidden.size ? { ...config, devices: config.devices.filter((d) => !hidden.has(d.id)) } : config
  }, [config])

  const deviceIds = view?.devices.map((d) => d.id).join(',')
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
    setTabs((prev) => {
      const i = prev.indexOf(id)
      const rest = prev.filter((t) => t !== id)
      setActiveTab((cur) => {
        if (cur !== id) return cur
        if (rest.length > 0) return rest[Math.min(i, rest.length - 1)]
        return hasHome ? null : cur
      })
      // A device-only window with no tabs left has nothing to show.
      if (!hasHome && rest.length === 0) queueMicrotask(() => window.close())
      return rest
    })
  }

  const showPage = (p: Page): void => {
    setPage(p)
    setActiveTab(null)
  }

  useEffect(() => {
    if (hasHome) return
    if (tabs.length === 0) return
    if (activeTab === null || !tabs.includes(activeTab)) setActiveTab(tabs[0])
  }, [hasHome, tabs, activeTab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.key !== 'Tab' || tabs.length === 0) return
      const dialogOpen = [...document.querySelectorAll('.modal-backdrop')].some((m) => m.getClientRects().length > 0)
      if (dialogOpen) return
      e.preventDefault()
      e.stopPropagation()
      const order: (string | null)[] = hasHome ? [null, ...tabs] : [...tabs]
      const i = Math.max(0, order.indexOf(activeTab))
      setActiveTab(order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length])
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [tabs, activeTab, hasHome])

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

  if (!vault || !vault.unlocked || !view) {
    return (
      <div className="app">
        <TitleBar home={hasHome} />
        {vault && !vault.unlocked ? (
          <LockScreen exists={vault.exists} onUnlocked={refreshVault} onReset={refreshVault} />
        ) : (
          <div className="loading">Loading…</div>
        )}
      </div>
    )
  }

  const openDevices = tabs.map((id) => view.devices.find((d) => d.id === id)).filter((d) => !!d)
  const online = view.devices.filter((d) => statuses[d.id]?.state === 'online').length
  const nav = NAV.filter((n) => view.expertMode || !n.expert)
  const shown: Page = page === 'settings' || nav.some((n) => n.page === page) ? page : 'dashboard'
  const currentCampaign = campaigns && selectedCampaign(campaigns, campaignId)
  const showHome = hasHome && activeTab === null

  return (
    <VerboseContext.Provider value={view.verbose}>
      <div className="app">
        <TitleBar
          home={hasHome}
          tabs={openDevices.map((d) => ({
            id: d.id,
            name: d.name,
            host: d.host,
            program: programOf(view, d)?.name,
            state: statuses[d.id]?.state ?? 'offline'
          }))}
          activeTab={activeTab}
          online={online}
          offline={view.devices.length - online}
          onHome={hasHome ? () => setActiveTab(null) : undefined}
          onSelect={setActiveTab}
          onClose={closeTab}
          onDetach={closeTab}
        />
        {hasHome && (
          <div className="home" hidden={!showHome}>
            <aside className="sidebar">
              <nav>
                {nav.map((n) => (
                  <Fragment key={n.page}>
                    <button className={shown === n.page ? 'active' : ''} title={n.label} onClick={() => showPage(n.page)}>
                      {n.icon}
                      <span>{n.label}</span>
                    </button>
                    {n.page === 'campaigns' && campaigns && campaigns.length > 0 && (
                      <div className="nav-children">
                        {campaigns.map((c) => {
                          const summary = campaignSummary(c, view)
                          const active = shown === 'campaigns' && c.id === currentCampaign?.id
                          return (
                            <button
                              key={c.id}
                              className={`nav-child ${active ? 'active' : ''}`}
                              title={`${c.name}\n${summary.text}`}
                              onClick={() => {
                                selectCampaign(c.id)
                                showPage('campaigns')
                              }}
                            >
                              <span className="nav-child-name">{c.name}</span>
                              {summary.running ? (
                                <span className="dot connecting" />
                              ) : (
                                summary.failed > 0 && <span className="dot offline" />
                              )}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </Fragment>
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
              {shown === 'settings' && <Settings config={view} onSave={save} />}
              {shown === 'campaigns' && (
                <CampaignsPage
                  config={view}
                  statuses={statuses}
                  campaigns={campaigns}
                  setCampaigns={setCampaigns}
                  selectedId={campaignId}
                  onSelect={selectCampaign}
                />
              )}
              {shown === 'programs' && <ProgramsPage config={view} onSave={save} onChecks={() => showPage('checks')} />}
              {shown === 'checks' && <ChecksPage config={view} statuses={statuses} onSave={save} />}
              {shown === 'actions' && <ActionsPage config={view} statuses={statuses} onSave={save} />}
              {shown === 'dashboard' && (
                <Dashboard
                  config={view}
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
        )}
        {openDevices.length > 0 && (
          <div className="devices" hidden={showHome}>
            {openDevices.map((device) => (
              <DeviceView
                key={device.id}
                active={device.id === activeTab}
                device={{ ...device, username: device.username || view.defaultUsername }}
                status={statuses[device.id]}
                buttons={view.buttons}
                config={view}
                statuses={statuses}
                onSave={save}
                checkResults={checkResults[device.id]}
                actionRun={actionRuns[device.id]}
              />
            ))}
          </div>
        )}
        {hasHome && dialog !== null && (
          <DeviceDialog
            key={dialog}
            config={view}
            device={view.devices.find((d) => d.id === dialog)}
            onSave={save}
            onClose={() => setDialog(null)}
            onRemoved={() => showPage('dashboard')}
          />
        )}
      </div>
    </VerboseContext.Provider>
  )
}
