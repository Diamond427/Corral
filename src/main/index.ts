import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
  type IpcMainInvokeEvent,
  type NativeImage,
  type WebContents
} from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startMocks } from '../../scripts/mock-jetsons.cjs'
import type {
  Action,
  AppConfig,
  Campaign,
  CampaignCells,
  CoreCheck,
  DeviceStatus,
  DeviceTabPark,
  FileTab,
  JsFunction,
  MockStatus,
  UsageKind,
  VaultState
} from '../shared/types'
import { ActionRunner } from './actions'
import { CampaignRunner } from './campaigns'
import { CheckRunner } from './checks'
import { catalogExportJson } from '../shared/catalogIo'
import { getPublicConfig, loadConfig, saveConfig } from './config'
import { DeviceManager, type ShellSink } from './devices'
import { FunctionRunner } from './functions'
import { History } from './history'
import { APP_NAME, checksFilePath, configDir, useDataDir } from './paths'
import { download, listDir, readHead, removeRemote, renameRemote, sftpPath, upload, writeRemote } from './transfer'
import { changeMaster, createVault, isUnlocked, lockVault, resetVault, unlockVault, vaultExists, verifyMaster } from './vault'

/** Every open Corral window; device tabs can be dragged between them. */
const windows = new Set<BrowserWindow>()
/** Set by a right master password; the next config save may turn expert mode on (and uses it up). */
let expertGranted = false

const broadcast = (channel: string, ...args: unknown[]): void => {
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

const manager = new DeviceManager((status: DeviceStatus) => {
  checks.onStatus(status)
  broadcast('status:update', status)
})

const history = new History((kind, id) => broadcast('history:update', kind, id))

const exec = (id: string, command: string, sudo: boolean, timeoutMs: number): ReturnType<DeviceManager['exec']> =>
  manager.exec(id, command, sudo, timeoutMs)
const functions = new FunctionRunner(exec)

const checks = new CheckRunner(
  { exec, functions },
  (result) => broadcast('checks:update', result),
  (device, results, startedAt) => history.recordChecks(device, results, startedAt)
)

const actions = new ActionRunner(manager, functions, (run) => broadcast('actions:update', run), history)

const campaigns = new CampaignRunner(
  { runner: { exec, functions }, actions, history, statuses: () => manager.statuses() },
  (campaign) => broadcast('campaigns:update', campaign)
)

function configure(config: AppConfig): void {
  history.configure(config)
  functions.configure(config)
  checks.configure(config)
  actions.configure(config)
  campaigns.configure(config)
}

function start(): void {
  const config = getPublicConfig()
  configure(config)
  manager.apply(config)
}

interface OwnedSink extends ShellSink {
  owner: WebContents
}

/** Initial device / file tabs for a window opened by dragging a tab out or popping a file viewer. */
type WindowSeed = {
  tabs?: string[]
  activeTab?: string | null
  /** File viewer tabs (each is a full-window FilePreview). */
  files?: FileTab[]
  activeFile?: string | null
  /** Parked device UI/shell for tabs opened by drag-out. */
  deviceParks?: DeviceTabPark[]
  /** False for windows opened by dragging a tab out: no home tab (only one home across the app). */
  home?: boolean
  x?: number
  y?: number
  width?: number
  height?: number
}

const fileTabId = (deviceId: string, filePath: string): string => `file:${deviceId}:${filePath}`

/** File tabs (with snapshots) waiting for the new window's renderer to call `files:takeSeed`. */
const pendingFileSeeds = new Map<string, { files: FileTab[]; activeFile: string | null }>()
const pendingFileSeedsByContents = new WeakMap<WebContents, { files: FileTab[]; activeFile: string | null }>()
/** Device parks waiting for the destination window (by device id, and by webContents for new windows). */
const pendingDeviceParks = new Map<string, DeviceTabPark>()
const pendingDeviceParksByContents = new WeakMap<WebContents, DeviceTabPark[]>()

type TabDropKind = 'stay' | 'merge' | 'detach'

const containsPoint = (win: BrowserWindow, x: number, y: number): boolean => {
  const b = win.getBounds()
  return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
}

const windowOf = (e: IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender)

const dropKind = (source: BrowserWindow): { kind: TabDropKind; target?: BrowserWindow } => {
  const point = screen.getCursorScreenPoint()
  if (containsPoint(source, point.x, point.y)) return { kind: 'stay' }
  const target = [...windows].find((w) => w !== source && !w.isDestroyed() && containsPoint(w, point.x, point.y))
  if (target) return { kind: 'merge', target }
  return { kind: 'detach' }
}

const setMergeHighlight = (target: BrowserWindow | null): void => {
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send('tabs:highlight', target !== null && win === target)
  }
}

const openDialog = (
  e: IpcMainInvokeEvent,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> => {
  const win = windowOf(e)
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
}

function createWindow(seed: WindowSeed = {}): BrowserWindow {
  const width = seed.width ?? 1440
  const height = seed.height ?? 900
  const win = new BrowserWindow({
    width,
    height,
    minWidth: 800,
    minHeight: 560,
    ...(seed.x !== undefined && seed.y !== undefined ? { x: seed.x, y: seed.y } : {}),
    title: APP_NAME,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    // Must match --titlebar-h and the title bar colours in styles.css.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#171a21', symbolColor: '#d7dae0', height: 38 },
    ...(app.isPackaged ? {} : { icon: path.join(app.getAppPath(), 'build', 'icon.ico') }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  windows.add(win)

  const contents = win.webContents
  contents.on('preload-error', (_e, preloadPath, error) => console.error(`Preload failed (${preloadPath}):`, error))
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('render-process-gone', () => manager.closeShellsWhere((s) => (s as OwnedSink).owner === contents))
  contents.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) manager.closeShellsWhere((s) => (s as OwnedSink).owner === contents)
  })
  win.on('closed', () => {
    windows.delete(win)
    manager.closeShellsWhere((s) => (s as OwnedSink).owner === contents)
  })

  const parts: string[] = []
  if (seed.home === false) parts.push('home=0')
  if (seed.tabs && seed.tabs.length > 0) {
    parts.push(`tabs=${encodeURIComponent(seed.tabs.join(','))}`)
    parts.push(`active=${encodeURIComponent(seed.activeTab ?? seed.tabs[0] ?? '')}`)
  }
  /** Snapshots stay in memory keyed by this window; hash only marks "expect file tabs". */
  let fileSeedToken: string | undefined
  if (seed.files && seed.files.length > 0) {
    fileSeedToken = randomUUID()
    const packed = {
      files: seed.files.map((f) => ({ ...f, epoch: f.epoch ?? Date.now() })),
      activeFile: seed.activeFile ?? seed.files[0]?.id ?? null
    }
    pendingFileSeeds.set(fileSeedToken, packed)
    pendingFileSeedsByContents.set(contents, packed)
    parts.push(`fileSeed=${fileSeedToken}`)
    parts.push(`activeFile=${encodeURIComponent(packed.activeFile ?? '')}`)
  }
  win.on('closed', () => {
    if (fileSeedToken) pendingFileSeeds.delete(fileSeedToken)
  })
  const hash = parts.length ? `#${parts.join('&')}` : ''
  if (seed.deviceParks && seed.deviceParks.length > 0) {
    pendingDeviceParksByContents.set(contents, seed.deviceParks)
    for (const park of seed.deviceParks) pendingDeviceParks.set(park.deviceId, park)
  }
  if (fileSeedToken || (seed.deviceParks && seed.deviceParks.length > 0)) {
    contents.once('did-finish-load', () => {
      setTimeout(() => {
        const packed = pendingFileSeedsByContents.get(contents) ?? (fileSeedToken ? pendingFileSeeds.get(fileSeedToken) : undefined)
        if (packed) contents.send('tabs:seedFiles', packed.files, packed.activeFile)
        const parks = pendingDeviceParksByContents.get(contents)
        if (parks) for (const park of parks) contents.send('tabs:devicePark', park)
      }, 150)
    })
  }
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}${hash}`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: hash.replace(/^#/, '') })
  }
  return win
}

type TransferProg = (bytesDone: number, bytesTotal: number, filesDone?: number, filesTotal?: number) => void

async function downloadAll(
  id: string,
  remotePaths: string[],
  dir: string,
  onProgress?: TransferProg
): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  for (const p of remotePaths) {
    const t = await manager.withSftp(id, (sftp) =>
      download(sftp, sftpPath(p), dir, (bd, bt, fd = 0, ft = 0) => {
        onProgress?.(bytes + bd, bytes + bt, files + fd, files + ft)
      })
    )
    files += t.files
    bytes += t.bytes
  }
  onProgress?.(bytes, bytes, files, files)
  return { files, bytes }
}

function transferProgressSender(sender: WebContents, token: number | undefined): TransferProg | undefined {
  if (token === undefined) return undefined
  let last = 0
  return (bytesDone, bytesTotal, filesDone = 0, filesTotal = 0): void => {
    const now = Date.now()
    if (sender.isDestroyed() || (now - last < 50 && bytesDone < bytesTotal && filesDone < filesTotal)) return
    last = now
    sender.send('files:transferProgress', token, { bytesDone, bytesTotal, filesDone, filesTotal })
  }
}

/** Dragged files are copied here first; Explorer copies them from here after the drop, so they are removed later. */
function dragRoot(): string {
  const root = path.join(app.getPath('temp'), 'corral-drag')
  fs.mkdirSync(root, { recursive: true })
  const hourAgo = Date.now() - 3600_000
  for (const name of fs.readdirSync(root)) {
    const p = path.join(root, name)
    if (fs.statSync(p).mtimeMs < hourAgo) fs.rmSync(p, { recursive: true, force: true })
  }
  return root
}

function fallbackDragIcon(): NativeImage {
  const px = Buffer.alloc(16 * 16 * 4)
  for (let i = 0; i < px.length; i += 4) px.set([0x00, 0xb9, 0x76, 0xff], i)
  return nativeImage.createFromBitmap(px, { width: 16, height: 16 })
}

let mocks: (Awaited<ReturnType<typeof startMocks>> & { password: string }) | null = null

const mockStatus = (): MockStatus => (mocks ? { running: true, hosts: mocks.hosts, password: mocks.password } : { running: false, hosts: [] })

async function stopMocks(): Promise<void> {
  const running = mocks
  mocks = null
  await running?.close()
}

function requireUnlocked(): void {
  if (!isUnlocked()) throw new Error('App is locked')
}

function lock(): void {
  expertGranted = false
  campaigns.stopAll()
  actions.stopAll()
  manager.stopAll()
  checks.stop()
  lockVault()
  broadcast('vault:locked')
}

function registerIpc(): void {
  ipcMain.handle('vault:state', (): VaultState => ({ exists: vaultExists(), unlocked: isUnlocked() }))
  ipcMain.handle('vault:create', async (_e, master: string) => {
    await createVault(master)
    start()
    broadcast('vault:unlocked')
  })
  ipcMain.handle('vault:unlock', async (_e, master: string) => {
    const ok = await unlockVault(master)
    if (ok) {
      start()
      broadcast('vault:unlocked')
    }
    return ok
  })
  ipcMain.handle('vault:lock', () => lock())
  ipcMain.handle('vault:change', (_e, current: string, next: string) => {
    requireUnlocked()
    return changeMaster(current, next)
  })
  ipcMain.handle('vault:verify', async (_e, master: string) => {
    requireUnlocked()
    const ok = await verifyMaster(master)
    expertGranted = ok
    return ok
  })
  ipcMain.handle('vault:reset', () => {
    lock()
    resetVault()
  })

  ipcMain.handle('config:get', () => getPublicConfig())

  ipcMain.handle('config:save', (_e, request: AppConfig) => {
    requireUnlocked()
    if ((request.expertMode || request.developerMode) && !getPublicConfig().expertMode) {
      if (!expertGranted) throw new Error('Enter the master password to turn on expert mode.')
      expertGranted = false
    }
    const next = request
    const changed = new Set(
      next.devices
        .filter((d) => (d.auth === 'custom' && d.password !== undefined) || (d.auth === 'default' && next.defaultPassword !== undefined))
        .map((d) => d.id)
    )
    const saved = saveConfig(next)
    configure(saved)
    manager.apply(saved, changed)
    if (!saved.developerMode) void stopMocks()
    broadcast('config:update', saved)
    return saved
  })

  ipcMain.handle('files:list', (_e, id: string, dir: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => listDir(sftp, dir))
  })
  ipcMain.handle('files:download', async (e, id: string, remotePaths: string[], token?: number) => {
    requireUnlocked()
    const res = await openDialog(e, {
      title: remotePaths.length === 1 ? `Save ${path.posix.basename(remotePaths[0])} into folder` : `Save ${remotePaths.length} items into folder`,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dir = res.filePaths[0]
    const t = await downloadAll(id, remotePaths, dir, transferProgressSender(e.sender, token))
    return { dir, ...t }
  })
  ipcMain.handle('files:drag', async (e, id: string, remotePaths: string[], token?: number) => {
    requireUnlocked()
    const dir = path.join(dragRoot(), randomUUID())
    await downloadAll(id, remotePaths, dir, transferProgressSender(e.sender, token))
    const files = remotePaths.map((p) => path.join(dir, path.posix.basename(p)))
    const icon = await app.getFileIcon(files[0]).catch(() => null)
    e.sender.startDrag({ file: files[0], files, icon: icon && !icon.isEmpty() ? icon : fallbackDragIcon() })
  })
  ipcMain.handle('files:rename', (_e, id: string, from: string, to: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => renameRemote(sftp, from, to))
  })
  ipcMain.handle('files:remove', async (_e, id: string, remotePaths: string[]) => {
    requireUnlocked()
    const paths = [...new Set(remotePaths.map((p) => p.trim()).filter(Boolean))]
    if (paths.length === 0) return
    await manager.withSftp(id, async (sftp) => {
      for (const p of paths) await removeRemote(sftp, sftpPath(p))
    })
  })
  ipcMain.handle('files:read', (e, id: string, p: string, maxBytes: number, token?: number) => {
    requireUnlocked()
    let last = 0
    const progress = (done: number, total: number): void => {
      const now = Date.now()
      if (token === undefined || e.sender.isDestroyed() || (now - last < 50 && done < total)) return
      last = now
      e.sender.send('files:readProgress', token, done, total)
    }
    return manager.withSftp(id, (sftp) => readHead(sftp, p, maxBytes, progress))
  })
  ipcMain.handle('files:write', (_e, id: string, p: string, data: Uint8Array, expectMtime?: number) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => writeRemote(sftp, p, data, expectMtime))
  })
  ipcMain.handle('files:upload', async (e, id: string, remoteDir: string, localPaths?: string[], token?: number) => {
    requireUnlocked()
    let paths = localPaths
    if (!paths) {
      const res = await openDialog(e, {
        title: `Upload into ${remoteDir}`,
        properties: ['openFile', 'multiSelections']
      })
      if (res.canceled) return null
      paths = res.filePaths
    }
    const onProgress = transferProgressSender(e.sender, token)
    let files = 0
    let bytes = 0
    for (const p of paths) {
      const t = await manager.withSftp(id, (sftp) =>
        upload(sftp, p, sftpPath(remoteDir), (bd, bt, fd = 0, ft = 0) => {
          onProgress?.(bytes + bd, bytes + bt, files + fd, files + ft)
        })
      )
      files += t.files
      bytes += t.bytes
    }
    onProgress?.(bytes, bytes, files, files)
    return { files, bytes }
  })

  ipcMain.handle('mocks:status', () => mockStatus())
  ipcMain.handle('mocks:start', async (_e, count: number, port: number, password: string) => {
    requireUnlocked()
    await stopMocks()
    const n = Math.min(30, Math.max(1, Math.round(count)))
    let started: Awaited<ReturnType<typeof startMocks>>
    try {
      started = await startMocks({ count: n, basePort: port, password, spread: true, log: () => {} })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EACCES' || code === 'EADDRINUSE') throw new Error(`Port ${port} is in use by another program. Try another port.`)
      throw err
    }
    mocks = { ...started, password }
    return mockStatus()
  })
  ipcMain.handle('mocks:stop', async () => {
    await stopMocks()
    return mockStatus()
  })

  ipcMain.handle('checks:all', () => checks.all())
  ipcMain.handle('checks:run', (_e, id?: string) => {
    requireUnlocked()
    return id ? checks.runDevice(id) : checks.runAll()
  })
  ipcMain.handle('checks:probe', (_e, id: string, check: CoreCheck) => {
    requireUnlocked()
    return checks.probe(id, check)
  })
  ipcMain.handle('checks:test', (_e, id: string, check: CoreCheck) => {
    requireUnlocked()
    return checks.test(id, check)
  })

  ipcMain.handle('actions:all', () => actions.all())
  ipcMain.handle('actions:run', (_e, deviceId: string, actionId: string, params?: Record<string, string>) => {
    requireUnlocked()
    actions.run(deviceId, actionId, params ?? {})
  })
  ipcMain.handle('actions:test', (_e, deviceId: string, action: Action, params?: Record<string, string>) => {
    requireUnlocked()
    return actions.test(deviceId, action, params ?? {})
  })
  ipcMain.handle('actions:stop', (_e, runId: string) => actions.stop(runId))
  ipcMain.handle('functions:test', (_e, deviceId: string, fn: JsFunction, args: Record<string, string>, strict?: boolean) => {
    requireUnlocked()
    return functions.test(deviceId, fn, args ?? {}, !!strict)
  })
  ipcMain.handle('history:get', (_e, kind: UsageKind, id: string) => {
    requireUnlocked()
    return history.get(kind, id)
  })

  ipcMain.handle('campaigns:all', () => {
    requireUnlocked()
    return campaigns.all()
  })
  ipcMain.handle('campaigns:save', (_e, list: Campaign[]) => {
    requireUnlocked()
    const saved = campaigns.save(list)
    broadcast('campaigns:saved', saved)
    return saved
  })

  /** While dragging a device tab: stay / merge / detach under the cursor (also highlights the merge target). */
  ipcMain.handle('tabs:target', (e): TabDropKind => {
    const source = windowOf(e)
    if (!source) return 'stay'
    const { kind, target } = dropKind(source)
    setMergeHighlight(kind === 'merge' ? (target ?? null) : null)
    return kind
  })
  ipcMain.handle('tabs:dragEnd', () => setMergeHighlight(null))

  const asFileTab = (file: FileTab | { id?: string; deviceId?: string; path?: string; name?: string; size?: number; snapshot?: FileTab['snapshot']; epoch?: number }): FileTab | null => {
    if (!file || typeof file.deviceId !== 'string' || typeof file.path !== 'string' || typeof file.name !== 'string') return null
    return {
      id: typeof file.id === 'string' ? file.id : fileTabId(file.deviceId, file.path),
      deviceId: file.deviceId,
      path: file.path,
      name: file.name,
      size: typeof file.size === 'number' ? file.size : 0,
      ...(file.snapshot ? { snapshot: file.snapshot } : {}),
      epoch: typeof file.epoch === 'number' ? file.epoch : Date.now()
    }
  }

  ipcMain.handle('files:takeSeed', (e, token: string): FileTab[] | null => {
    // Keep the seed until the window closes — React Strict Mode remounts and takes twice.
    const fromContents = pendingFileSeedsByContents.get(e.sender)
    if (fromContents) return fromContents.files
    if (typeof token !== 'string' || !token) return null
    return pendingFileSeeds.get(token)?.files ?? null
  })

  /** Drop a dragged device tab: merge into another window under the cursor, or open a new one (no home tab). */
  ipcMain.handle('tabs:drop', (e, deviceId: string, park?: DeviceTabPark): 'stay' | 'moved' | 'detached' => {
    requireUnlocked()
    setMergeHighlight(null)
    const source = windowOf(e)
    if (!source || typeof deviceId !== 'string' || !deviceId) return 'stay'
    const { kind, target } = dropKind(source)
    if (kind === 'stay') return 'stay'

    const packed: DeviceTabPark | undefined =
      park && park.deviceId === deviceId
        ? park
        : park
          ? { ...park, deviceId }
          : undefined
    if (packed?.shellSessionId) manager.parkShell(packed.shellSessionId)

    if (kind === 'merge' && target) {
      if (packed) pendingDeviceParks.set(deviceId, packed)
      target.webContents.send('tabs:accept', deviceId, packed)
      if (target.isMinimized()) target.restore()
      target.focus()
      return 'moved'
    }

    const point = screen.getCursorScreenPoint()
    const from = source.getBounds()
    const display = screen.getDisplayNearestPoint(point)
    const work = display.workArea
    const width = from.width
    const height = from.height
    const x = Math.min(Math.max(work.x, point.x - 120), work.x + work.width - Math.min(width, 400))
    const y = Math.min(Math.max(work.y, point.y - 20), work.y + work.height - Math.min(height, 300))
    createWindow({
      tabs: [deviceId],
      activeTab: deviceId,
      home: false,
      deviceParks: packed ? [packed] : undefined,
      x,
      y,
      width,
      height
    }).focus()
    return 'detached'
  })

  ipcMain.handle('tabs:takeDevicePark', (e, deviceId: string): DeviceTabPark | null => {
    if (typeof deviceId !== 'string' || !deviceId) return null
    const fromContents = pendingDeviceParksByContents.get(e.sender)?.find((p) => p.deviceId === deviceId)
    if (fromContents) return fromContents
    const park = pendingDeviceParks.get(deviceId) ?? null
    if (park) pendingDeviceParks.delete(deviceId)
    return park
  })

  /** Drop a dragged file tab: merge into another window, or open a new one (no home tab). */
  ipcMain.handle(
    'tabs:dropFile',
    (
      e,
      raw: {
        id?: string
        deviceId?: string
        path?: string
        name?: string
        size?: number
        snapshot?: FileTab['snapshot']
        epoch?: number
      }
    ): 'stay' | 'moved' | 'detached' => {
    requireUnlocked()
    setMergeHighlight(null)
    const source = windowOf(e)
    const tab = asFileTab(raw)
    if (!source || !tab) return 'stay'
    const { kind, target } = dropKind(source)
    if (kind === 'stay') return 'stay'

    if (kind === 'merge' && target) {
      target.webContents.send('tabs:acceptFile', tab)
      if (target.isMinimized()) target.restore()
      target.focus()
      return 'moved'
    }

    const point = screen.getCursorScreenPoint()
    const from = source.getBounds()
    const display = screen.getDisplayNearestPoint(point)
    const work = display.workArea
    const width = from.width
    const height = from.height
    const x = Math.min(Math.max(work.x, point.x - 120), work.x + work.width - Math.min(width, 400))
    const y = Math.min(Math.max(work.y, point.y - 20), work.y + work.height - Math.min(height, 300))
    createWindow({ home: false, files: [tab], activeFile: tab.id, x, y, width, height }).focus()
    return 'detached'
  })

  /** Open a file viewer as a tab in a new window (no home tab). */
  ipcMain.handle('files:popOut', (e, file: { deviceId?: string; path?: string; name?: string; size?: number }) => {
    requireUnlocked()
    const tab = asFileTab(file)
    if (!tab) throw new Error('Invalid file')
    const source = windowOf(e)
    const from = source?.getBounds() ?? { x: 80, y: 80, width: 1100, height: 800 }
    const display = screen.getDisplayNearestPoint({ x: from.x, y: from.y })
    const work = display.workArea
    const width = from.width
    const height = from.height
    const x = Math.min(Math.max(work.x, from.x + 36), work.x + work.width - Math.min(width, 400))
    const y = Math.min(Math.max(work.y, from.y + 36), work.y + work.height - Math.min(height, 300))
    createWindow({ home: false, files: [tab], activeFile: tab.id, x, y, width, height }).focus()
  })

  ipcMain.handle('campaigns:run', (_e, target: CampaignCells) => {
    requireUnlocked()
    campaigns.run(target)
  })
  ipcMain.handle('campaigns:fix', (_e, target: CampaignCells, params?: Record<string, string>) => {
    requireUnlocked()
    campaigns.fix(target, params ?? {})
  })
  ipcMain.handle('campaigns:stop', (_e, id: string, tableId: string) => campaigns.stop(id, tableId))
  ipcMain.handle('campaigns:clear', (_e, id: string, tableId: string, cells?: CampaignCells['cells']) => {
    requireUnlocked()
    campaigns.clear(id, tableId, cells)
  })

  ipcMain.handle('status:all', () => manager.statuses())
  ipcMain.handle('device:exec', (_e, id: string, command: string, sudo?: boolean) => manager.exec(id, command, sudo))
  ipcMain.handle('device:forgetHostKey', (_e, id: string) => manager.forgetHostKey(id))

  ipcMain.handle('shell:open', (e, id: string, cols: number, rows: number) => {
    const owner = e.sender
    let sessionId = ''
    const sink: OwnedSink = {
      owner,
      onData: (data) => !owner.isDestroyed() && owner.send('shell:data', sessionId, data),
      onExit: (reason) => !owner.isDestroyed() && owner.send('shell:exit', sessionId, reason)
    }
    return manager.openShell(id, cols, rows, sink).then((sid) => (sessionId = sid))
  })
  ipcMain.handle('shell:park', (_e, sid: string, epoch?: number) => manager.parkShell(sid, epoch))
  ipcMain.handle('shell:adopt', (e, sid: string, cols: number, rows: number) => {
    const owner = e.sender
    const sink: OwnedSink = {
      owner,
      onData: (data) => !owner.isDestroyed() && owner.send('shell:data', sid, data),
      onExit: (reason) => !owner.isDestroyed() && owner.send('shell:exit', sid, reason)
    }
    const epoch = manager.adoptShell(sid, sink)
    if (epoch) manager.resizeShell(sid, cols, rows)
    return epoch
  })
  ipcMain.handle('shell:has', (_e, sid: string) => manager.hasShell(sid))
  ipcMain.handle('shell:closeParked', (_e, sid: string) => manager.closeParkedShell(sid))
  ipcMain.on('shell:write', (_e, sid: string, data: string) => manager.writeShell(sid, data))
  ipcMain.on('shell:resize', (_e, sid: string, cols: number, rows: number) => manager.resizeShell(sid, cols, rows))
  // invoke (not send) so unmount can await and Strict Mode remount won't race a late close.
  ipcMain.handle('shell:close', (e, sid: string) => manager.closeShell(sid, { owner: e.sender }))

  ipcMain.handle('app:openConfigFolder', () => shell.openPath(configDir()))
  ipcMain.handle('app:checksFilePath', () => checksFilePath())
  ipcMain.handle('app:showChecksFile', () => {
    const file = checksFilePath()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else void shell.openPath(path.dirname(file))
  })
  ipcMain.handle('app:pickKeyFile', async (e) => {
    const res = await openDialog(e, {
      title: 'Select SSH private key',
      defaultPath: path.join(app.getPath('home'), '.ssh'),
      properties: ['openFile', 'showHiddenFiles']
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('app:openLocalPath', async (_e, p: string) => {
    const error = await shell.openPath(p)
    if (error) throw new Error(error)
  })
  ipcMain.handle('app:pickLocalPath', async (e, mode: 'file' | 'folder') => {
    const res = await openDialog(e, {
      title: mode === 'file' ? 'Select a file' : 'Select a folder',
      properties: [mode === 'file' ? 'openFile' : 'openDirectory', 'createDirectory']
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('catalog:export', async (e) => {
    requireUnlocked()
    const win = BrowserWindow.fromWebContents(e.sender)
    const options = {
      title: 'Export programs, checks and actions',
      defaultPath: 'corral-catalog.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (res.canceled || !res.filePath) return null
    const cfg = getPublicConfig()
    fs.writeFileSync(res.filePath, catalogExportJson(cfg), 'utf-8')
    return res.filePath
  })
  ipcMain.handle('catalog:read', async (e) => {
    requireUnlocked()
    const res = await openDialog(e, {
      title: 'Import programs, checks and actions',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const file = res.filePaths[0]
    return { name: path.basename(file), text: fs.readFileSync(file, 'utf-8') }
  })
}

app.setName(APP_NAME)
useDataDir()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = [...windows][0]
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  void app.whenReady().then(() => {
    try {
      loadConfig()
      history.load()
      campaigns.load()
    } catch (err) {
      dialog.showErrorBox(
        'Cannot read settings',
        `${(err as Error).message}\n\nFix or remove the file, then start the app again.`
      )
      app.quit()
      return
    }
    registerIpc()
    createWindow()
  })

  app.on('window-all-closed', () => {
    lock()
    app.quit()
  })
  app.on('will-quit', () => {
    history.flush()
    campaigns.flush()
    void stopMocks()
    fs.rmSync(path.join(app.getPath('temp'), 'corral-drag'), { recursive: true, force: true })
  })
}
