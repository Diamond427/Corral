import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { programOf } from '../../shared/checkTree'
import { isMockHost } from '../../shared/naming'
import type { ActionRun, AppConfig, DeviceChecks, DeviceStatus, FileTab, VaultState } from '../../shared/types'
import ActionsPage from './ActionsPage'
import { api, errorText } from './api'
import ChecksPage from './ChecksPage'
import Dashboard from './Dashboard'
import DeviceDialog from './DeviceDialog'
import DeviceView from './DeviceView'
import { campaignSummary, selectedCampaign, useCampaigns, useSelectedCampaign } from './campaignState'
import CampaignsPage from './CampaignsPage'
import FilePreview from './FilePreview'
import { ActionsIcon, CampaignsIcon, ChecksIcon, DashboardIcon, LockIcon, ProgramsIcon, SettingsIcon } from './icons'
import LockScreen from './LockScreen'
import ProgramsPage from './ProgramsPage'
import Settings from './Settings'
import TitleBar, { type TitleTab } from './TitleBar'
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

function parseFileTabs(raw: string | null): FileTab[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const f = item as Record<string, unknown>
      if (typeof f.deviceId !== 'string' || typeof f.path !== 'string' || typeof f.name !== 'string') return []
      const id = typeof f.id === 'string' ? f.id : `file:${f.deviceId}:${f.path}`
      return [{ id, deviceId: f.deviceId, path: f.path, name: f.name, size: typeof f.size === 'number' ? f.size : 0 }]
    })
  } catch {
    return []
  }
}

/**
 * Seed from the URL hash when this window was opened by dragging a tab out
 * (`#home=0&tabs=…&active=…`) or popping a file viewer (`#home=0&files=…`).
 * Only the first window keeps the home tab.
 */
function readTabSeed(): {
  tabs: string[]
  active: string | null
  files: FileTab[]
  activeFile: string | null
  home: boolean
} {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  const home = params.get('home') !== '0'
  const tabs = (params.get('tabs') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const active = params.get('active')
  const files = parseFileTabs(params.get('files'))
  const activeFile = params.get('activeFile')
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  return {
    tabs,
    active: active && tabs.includes(active) ? active : tabs[0] ?? null,
    files,
    activeFile: activeFile && files.some((f) => f.id === activeFile) ? activeFile : files[0]?.id ?? null,
    home
  }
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
  /** The device tab shown; null: the home tab (home window only), or a file tab is active. */
  const [activeTab, setActiveTab] = useState<string | null>(() => (tabSeed.activeFile ? null : tabSeed.active))
  /** File viewer tabs (popped out of the dialog into their own window). */
  const [fileTabs, setFileTabs] = useState<FileTab[]>(() => tabSeed.files)
  const [activeFile, setActiveFile] = useState<string | null>(() => tabSeed.activeFile)
  const [dirtyFiles, setDirtyFiles] = useState<Record<string, boolean>>({})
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
      setFileTabs([])
      setActiveFile(null)
      setDirtyFiles({})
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
      setFileTabs((prev) => {
        const next = prev.filter((f) => ids.has(f.deviceId))
        setActiveFile((cur) => (cur && !next.some((f) => f.id === cur) ? next[0]?.id ?? null : cur))
        return next
      })
    })
    const offAccept = api.onAcceptDeviceTab((id) => {
      setTabs((prev) => (prev.includes(id) ? prev : [...prev, id]))
      setActiveFile(null)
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
    setFileTabs((prev) => {
      if (prev.every((f) => ids.has(f.deviceId))) return prev
      const next = prev.filter((f) => ids.has(f.deviceId))
      setActiveFile((cur) => (cur && !next.some((f) => f.id === cur) ? next[0]?.id ?? null : cur))
      return next
    })
  }, [deviceIds])

  const openTab = (id: string): void => {
    setTabs((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setActiveFile(null)
    setActiveTab(id)
  }

  const closeWindowIfEmpty = (deviceRest: string[], fileRest: FileTab[]): void => {
    if (!hasHome && deviceRest.length === 0 && fileRest.length === 0) queueMicrotask(() => window.close())
  }

  const closeTab = (id: string): void => {
    setTabs((prev) => {
      const i = prev.indexOf(id)
      const rest = prev.filter((t) => t !== id)
      setFileTabs((files) => {
        setActiveTab((cur) => {
          if (cur !== id) return cur
          if (rest.length > 0) return rest[Math.min(i, rest.length - 1)]
          if (files.length > 0) {
            setActiveFile(files[files.length - 1].id)
            return null
          }
          return hasHome ? null : cur
        })
        closeWindowIfEmpty(rest, files)
        return files
      })
      return rest
    })
  }

  const closeFileTab = (id: string): void => {
    const tab = fileTabs.find((f) => f.id === id)
    if (dirtyFiles[id] && tab && !confirm(`Discard your changes to ${tab.name}?`)) return
    setFileTabs((prev) => {
      const i = prev.findIndex((f) => f.id === id)
      const rest = prev.filter((f) => f.id !== id)
      setDirtyFiles((d) => {
        const next = { ...d }
        delete next[id]
        return next
      })
      setTabs((deviceTabs) => {
        setActiveFile((cur) => {
          if (cur !== id) return cur
          if (rest.length > 0) return rest[Math.min(Math.max(i, 0), rest.length - 1)].id
          if (deviceTabs.length > 0) {
            setActiveTab(deviceTabs[deviceTabs.length - 1])
            return null
          }
          return null
        })
        closeWindowIfEmpty(deviceTabs, rest)
        return deviceTabs
      })
      return rest
    })
  }

  const selectTitleTab = (id: string): void => {
    if (fileTabs.some((f) => f.id === id)) {
      setActiveTab(null)
      setActiveFile(id)
      return
    }
    setActiveFile(null)
    setActiveTab(id)
  }

  const closeTitleTab = (id: string): void => {
    if (fileTabs.some((f) => f.id === id)) closeFileTab(id)
    else closeTab(id)
  }

  const showPage = (p: Page): void => {
    setPage(p)
    setActiveFile(null)
    setActiveTab(null)
  }

  useEffect(() => {
    if (hasHome) return
    if (activeFile && fileTabs.some((f) => f.id === activeFile)) return
    if (fileTabs.length > 0 && (activeTab === null || !tabs.includes(activeTab ?? ''))) {
      setActiveFile(fileTabs[0].id)
      setActiveTab(null)
      return
    }
    if (tabs.length === 0) return
    if (activeTab === null || !tabs.includes(activeTab)) setActiveTab(tabs[0])
  }, [hasHome, tabs, activeTab, fileTabs, activeFile])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.key !== 'Tab' || (tabs.length === 0 && fileTabs.length === 0)) return
      const dialogOpen = [...document.querySelectorAll('.modal-backdrop')].some((m) => m.getClientRects().length > 0)
      if (dialogOpen) return
      e.preventDefault()
      e.stopPropagation()
      const fileIds = fileTabs.map((f) => f.id)
      const order: (string | null)[] = hasHome ? [null, ...tabs, ...fileIds] : [...tabs, ...fileIds]
      const current = activeFile ?? activeTab
      const i = Math.max(0, order.indexOf(current))
      const next = order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length]
      if (next === null) {
        setActiveFile(null)
        setActiveTab(null)
      } else if (fileIds.includes(next)) {
        setActiveTab(null)
        setActiveFile(next)
      } else {
        setActiveFile(null)
        setActiveTab(next)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [tabs, activeTab, hasHome, fileTabs, activeFile])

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
    setFileTabs([])
    setActiveFile(null)
    setDirtyFiles({})
    setPage('dashboard')
    refreshVault()
  }

  const downloadFileTab = async (tab: FileTab): Promise<void> => {
    try {
      const t = await api.downloadFiles(tab.deviceId, [tab.path])
      if (t) void api.openLocalPath(t.dir)
    } catch (err) {
      alert(`Download failed: ${errorText(err)}`)
    }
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
  const showFile = activeFile !== null && fileTabs.some((f) => f.id === activeFile)
  const showHome = hasHome && activeTab === null && !showFile
  const titleTabs: TitleTab[] = [
    ...openDevices.map((d) => ({
      id: d.id,
      name: d.name,
      host: d.host,
      program: programOf(view, d)?.name,
      state: statuses[d.id]?.state ?? 'offline',
      kind: 'device' as const
    })),
    ...fileTabs.map((f) => {
      const device = view.devices.find((d) => d.id === f.deviceId)
      return {
        id: f.id,
        name: f.name,
        host: f.path,
        program: device ? `${device.name}${device.host ? ` · ${device.host}` : ''}` : undefined,
        state: statuses[f.deviceId]?.state ?? 'offline',
        kind: 'file' as const
      }
    })
  ]

  return (
    <VerboseContext.Provider value={view.verbose}>
      <div className="app">
        <TitleBar
          home={hasHome}
          tabs={titleTabs}
          activeTab={activeFile ?? activeTab}
          online={online}
          offline={view.devices.length - online}
          onHome={
            hasHome
              ? () => {
                  setActiveFile(null)
                  setActiveTab(null)
                }
              : undefined
          }
          onSelect={selectTitleTab}
          onClose={closeTitleTab}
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
          <div className="devices" hidden={showHome || showFile}>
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
        {fileTabs.length > 0 && (
          <div className="file-tabs" hidden={!showFile}>
            {fileTabs.map((f) => (
              <FilePreview
                key={f.id}
                mode="page"
                active={f.id === activeFile}
                deviceId={f.deviceId}
                path={f.path}
                name={f.name}
                size={f.size}
                onClose={() => closeFileTab(f.id)}
                onDownload={() => void downloadFileTab(f)}
                onDirtyChange={(dirty) =>
                  setDirtyFiles((prev) => (prev[f.id] === dirty ? prev : { ...prev, [f.id]: dirty }))
                }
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
