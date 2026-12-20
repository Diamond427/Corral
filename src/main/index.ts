import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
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
import { applyWebServer, broadcastWeb, clearWebSessions, stopWebServer, webStatus, type WebHost, type WebRpcClient } from './web'

/** Every open Corral window; device tabs can be dragged between them. */
const windows = new Set<BrowserWindow>()
/** The window with the home tab. Closing it hides to the tray instead of quitting. */
let mainWindow: BrowserWindow | null = null
/** Tray icon while the app stays running with no window. */
let tray: Tray | null = null
/** True once Quit was chosen, so the main window is allowed to close. */
let quitting = false
/** Set by a right master password; the next config save may turn expert mode on (and uses it up). */
let expertGranted = false

const broadcast = (channel: string, ...args: unknown[]): void => {
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
  broadcastWeb(channel, args)
}

/** One Electron window or one Chrome tab talking to the same handlers. */
interface RpcClient {
  id: string
  owner: unknown
  kind: 'window' | 'web'
  send(channel: string, ...args: unknown[]): void
  destroyed(): boolean
  window(): BrowserWindow | null
}

const handlers = new Map<string, (client: RpcClient, ...args: any[]) => unknown>()
const senders = new Map<string, (client: RpcClient, ...args: any[]) => void>()

const windowClients = new WeakMap<WebContents, RpcClient>()

function fromIpc(e: { sender: WebContents }): RpcClient {
  const existing = windowClients.get(e.sender)
  if (existing) return existing
  const client: RpcClient = {
    id: String(e.sender.id),
    owner: e.sender,
    kind: 'window',
    send: (channel, ...args) => {
      if (!e.sender.isDestroyed()) e.sender.send(channel, ...args)
    },
    destroyed: () => e.sender.isDestroyed(),
    window: () => BrowserWindow.fromWebContents(e.sender)
  }
  windowClients.set(e.sender, client)
  return client
}

const ownsContents = (sink: ShellSink, contents: WebContents): boolean =>
  ((sink as OwnedSink).owner as RpcClient | undefined)?.owner === contents

function handle(channel: string, fn: (client: RpcClient, ...args: any[]) => unknown): void {
  handlers.set(channel, fn)
  ipcMain.handle(channel, (e, ...args) => fn(fromIpc(e), ...args))
}

function contentsOf(client: RpcClient): WebContents | null {
  return client.kind === 'window' ? (client.owner as WebContents) : null
}

function onSend(channel: string, fn: (client: RpcClient, ...args: any[]) => void): void {
  senders.set(channel, fn)
  ipcMain.on(channel, (e, ...args) => fn(fromIpc(e), ...args))
}

const webClients = new Map<string, RpcClient & { markGone(): void }>()

function webClient(rpc: WebRpcClient): RpcClient {
  const existing = webClients.get(rpc.id)
  if (existing) return existing
  let alive = true
  const client: RpcClient & { markGone(): void } = {
    id: rpc.id,
    owner: rpc,
    kind: 'web',
    send: (channel, ...args) => {
      if (alive) rpc.send(channel, ...args)
    },
    destroyed: () => !alive,
    window: () => null,
    markGone: () => {
      alive = false
    }
  }
  webClients.set(rpc.id, client)
  return client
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
  owner: unknown
}

/** Initial device / file tabs for a window opened by dragging a tab out or popping a file viewer. */
type WindowSeed = {
  /** Tab tokens: device id, or `tabId~deviceId` for a duplicated tab. */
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
/** Device parks waiting for the destination window (by tab id, and by webContents for new windows). */
const pendingDeviceParks = new Map<string, DeviceTabPark>()

const parkKey = (park: DeviceTabPark): string => park.tabId || park.deviceId

const tabToken = (tabId: string, deviceId: string): string => (tabId === deviceId ? deviceId : `${tabId}~${deviceId}`)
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
  client: RpcClient,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> => {
  const win = client.window()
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
  if (seed.home !== false) {
    mainWindow = win
    win.on('close', (e) => {
      if (quitting) return
      e.preventDefault()
      win.hide()
      win.setSkipTaskbar(true)
    })
  }

  const contents = win.webContents
  contents.on('preload-error', (_e, preloadPath, error) => console.error(`Preload failed (${preloadPath}):`, error))
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('render-process-gone', () => manager.closeShellsWhere((s) => ownsContents(s, contents)))
  contents.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) manager.closeShellsWhere((s) => ownsContents(s, contents))
  })
  win.on('closed', () => {
    windows.delete(win)
    manager.closeShellsWhere((s) => ownsContents(s, contents))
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
    for (const park of seed.deviceParks) pendingDeviceParks.set(parkKey(park), park)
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

function trayIcon(): NativeImage {
  const root = app.getAppPath()
  const ico = nativeImage.createFromPath(path.join(root, 'build', 'icon.ico'))
  if (!ico.isEmpty()) return ico
  return nativeImage.createFromPath(path.join(root, 'build', 'icon.png'))
}

/** Show the home window again, creating it if it was destroyed. */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow()
    return
  }
  mainWindow.setSkipTaskbar(false)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function ensureTray(): void {
  if (tray) return
  const icon = trayIcon()
  if (icon.isEmpty()) {
    console.error('Tray icon missing (build/icon.ico)')
    return
  }
  tray = new Tray(icon)
  tray.setToolTip(APP_NAME)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Corral', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', () => showMainWindow())
  tray.on('double-click', () => showMainWindow())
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

function transferProgressSender(client: RpcClient, token: number | undefined): TransferProg | undefined {
  if (token === undefined) return undefined
  let last = 0
  return (bytesDone, bytesTotal, filesDone = 0, filesTotal = 0): void => {
    const now = Date.now()
    if (client.destroyed() || (now - last < 50 && bytesDone < bytesTotal && filesDone < filesTotal)) return
    last = now
    client.send('files:transferProgress', token, { bytesDone, bytesTotal, filesDone, filesTotal })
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

function webTempDir(): string {
  const dir = path.join(app.getPath('temp'), 'corral-web')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function crc32(buf: Buffer): number {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

/** Uncompressed ZIP of a downloaded folder, for Chrome downloads. */
function zipFolder(root: string, folderName: string): Buffer {
  const files: { name: string; data: Buffer }[] = []
  const walk = (dir: string, prefix: string): void => {
    const names = fs.readdirSync(dir)
    if (prefix) files.push({ name: `${prefix.replace(/\\/g, '/')}/`, data: Buffer.alloc(0) })
    for (const name of names) {
      const full = path.join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      if (fs.statSync(full).isDirectory()) walk(full, rel)
      else files.push({ name: rel.replace(/\\/g, '/'), data: fs.readFileSync(full) })
    }
  }
  walk(root, folderName)
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const crc = crc32(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(file.data.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const localFull = Buffer.concat([local, name, file.data])
    locals.push(localFull)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(file.data.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(Buffer.concat([central, name]))
    offset += localFull.length
  }
  const centralDir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralDir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDir, end])
}

function safeUploadRel(raw: string): string {
  const parts = raw.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..')
  return parts.join('/')
}

async function webDownloadFiles(deviceId: string, remotePaths: string[]): Promise<{ name: string; data: Buffer; mime: string }> {
  requireUnlocked()
  const paths = remotePaths.map((p) => p.trim()).filter(Boolean)
  if (paths.length === 0) throw new Error('Nothing to download')
  const tmp = path.join(webTempDir(), randomUUID())
  fs.mkdirSync(tmp, { recursive: true })
  try {
    for (const remotePath of paths) {
      await manager.withSftp(deviceId, (sftp) => download(sftp, sftpPath(remotePath), tmp, () => {}))
    }
    if (paths.length === 1) {
      const name = path.posix.basename(paths[0].replace(/\/+$/, '')) || 'download'
      const local = path.join(tmp, name)
      if (!fs.existsSync(local)) throw new Error(`${name} was not downloaded`)
      if (fs.statSync(local).isDirectory()) {
        return { name: `${name}.zip`, data: zipFolder(local, name), mime: 'application/zip' }
      }
      return { name, data: fs.readFileSync(local), mime: 'application/octet-stream' }
    }
    return { name: 'download.zip', data: zipFolder(tmp, ''), mime: 'application/zip' }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

async function webUploadFiles(
  deviceId: string,
  remoteDir: string,
  files: { name: string; data: Buffer }[]
): Promise<{ files: number; bytes: number }> {
  requireUnlocked()
  const tmp = path.join(webTempDir(), randomUUID())
  fs.mkdirSync(tmp, { recursive: true })
  try {
    const tops = new Set<string>()
    for (const file of files) {
      const folder = file.name.endsWith('/')
      const rel = safeUploadRel(file.name)
      if (!rel) continue
      const local = path.join(tmp, ...rel.split('/'))
      if (folder) fs.mkdirSync(local, { recursive: true })
      else {
        fs.mkdirSync(path.dirname(local), { recursive: true })
        fs.writeFileSync(local, file.data)
      }
      tops.add(rel.split('/')[0])
    }
    let count = 0
    let bytes = 0
    for (const top of tops) {
      const t = await manager.withSftp(deviceId, (sftp) => upload(sftp, path.join(tmp, top), sftpPath(remoteDir), () => {}))
      count += t.files
      bytes += t.bytes
    }
    return { files: count, bytes }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function webHost(): WebHost {
  return {
    rendererDir: path.join(__dirname, '../renderer'),
    rendererUrl: process.env['ELECTRON_RENDERER_URL'],
    vaultExists,
    isUnlocked,
    unlock: async (master) => {
      const ok = await unlockVault(master)
      if (ok) {
        start()
        broadcast('vault:unlocked')
      }
      return ok
    },
    create: async (master) => {
      await createVault(master)
      start()
      broadcast('vault:unlocked')
    },
    verify: (master) => verifyMaster(master),
    dispatch: async (rpc, channel, args) => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Unknown request ${channel}`)
      if (channel === 'vault:reset') throw new Error('Reset the master password from the Corral app on this PC.')
      if (channel !== 'vault:state' && channel !== 'vault:lock') requireUnlocked()
      return fn(webClient(rpc), ...args)
    },
    send: (rpc, channel, args) => {
      senders.get(channel)?.(webClient(rpc), ...args)
    },
    onGone: (rpc) => {
      webClients.get(rpc.id)?.markGone()
      webClients.delete(rpc.id)
      manager.closeShellsWhere((s) => ((s as OwnedSink).owner as RpcClient | undefined)?.owner === rpc)
    },
    downloadFile: webDownloadFiles,
    uploadFiles: webUploadFiles,
    saveUpload: async (name, data) => {
      requireUnlocked()
      const safe = path.basename(name).replace(/[<>:"/\\|?*]/g, '_') || 'file'
      const dest = path.join(webTempDir(), `${randomUUID()}-${safe}`)
      fs.writeFileSync(dest, data)
      return dest
    }
  }
}

function lock(): void {
  expertGranted = false
  campaigns.stopAll()
  actions.stopAll()
  manager.stopAll()
  checks.stop()
  lockVault()
  broadcast('vault:locked')
  // Close Chrome sockets after this turn so the vault:lock reply can still be sent.
  setImmediate(() => clearWebSessions())
}

function registerIpc(): void {
  handle('vault:state', (): VaultState => ({ exists: vaultExists(), unlocked: isUnlocked() }))
  handle('vault:create', async (_e, master: string) => {
    await createVault(master)
    start()
    broadcast('vault:unlocked')
  })
  handle('vault:unlock', async (_e, master: string) => {
    const ok = await unlockVault(master)
    if (ok) {
      start()
      broadcast('vault:unlocked')
    }
    return ok
  })
  handle('vault:lock', () => lock())
  handle('vault:change', (_e, current: string, next: string) => {
    requireUnlocked()
    return changeMaster(current, next)
  })
  handle('vault:verify', async (_e, master: string) => {
    requireUnlocked()
    const ok = await verifyMaster(master)
    expertGranted = ok
    return ok
  })
  handle('vault:reset', () => {
    lock()
    resetVault()
  })

  handle('config:get', () => getPublicConfig())

  handle('config:save', async (_e, request: AppConfig) => {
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
    try {
      await applyWebServer(saved.webServer, saved.webPort, webHost())
    } catch (err) {
      broadcast('config:update', saved)
      throw err
    }
    broadcast('config:update', saved)
    return saved
  })

  handle('files:list', (_e, id: string, dir: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => listDir(sftp, dir))
  })
  handle('files:download', async (e, id: string, remotePaths: string[], token?: number) => {
    requireUnlocked()
    const res = await openDialog(e, {
      title: remotePaths.length === 1 ? `Save ${path.posix.basename(remotePaths[0])} into folder` : `Save ${remotePaths.length} items into folder`,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dir = res.filePaths[0]
    const t = await downloadAll(id, remotePaths, dir, transferProgressSender(e, token))
    return { dir, ...t }
  })
  handle('files:drag', async (e, id: string, remotePaths: string[], token?: number) => {
    requireUnlocked()
    const sender = contentsOf(e)
    if (!sender) throw new Error('Drag files from the Corral app on this PC.')
    const dir = path.join(dragRoot(), randomUUID())
    await downloadAll(id, remotePaths, dir, transferProgressSender(e, token))
    const files = remotePaths.map((p) => path.join(dir, path.posix.basename(p)))
    const icon = await app.getFileIcon(files[0]).catch(() => null)
    sender.startDrag({ file: files[0], files, icon: icon && !icon.isEmpty() ? icon : fallbackDragIcon() })
  })
  handle('files:rename', (_e, id: string, from: string, to: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => renameRemote(sftp, from, to))
  })
  handle('files:remove', async (_e, id: string, remotePaths: string[]) => {
    requireUnlocked()
    const paths = [...new Set(remotePaths.map((p) => p.trim()).filter(Boolean))]
    if (paths.length === 0) return
    await manager.withSftp(id, async (sftp) => {
      for (const p of paths) await removeRemote(sftp, sftpPath(p))
    })
  })
  handle('files:read', (e, id: string, p: string, maxBytes: number, token?: number) => {
    requireUnlocked()
    let last = 0
    const progress = (done: number, total: number): void => {
      const now = Date.now()
      if (token === undefined || e.destroyed() || (now - last < 50 && done < total)) return
      last = now
      e.send('files:readProgress', token, done, total)
    }
    return manager.withSftp(id, (sftp) => readHead(sftp, p, maxBytes, progress))
  })
  handle('files:write', (_e, id: string, p: string, data: Uint8Array, expectMtime?: number) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => writeRemote(sftp, p, data, expectMtime))
  })
  handle('files:upload', async (e, id: string, remoteDir: string, localPaths?: string[], token?: number) => {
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
    const onProgress = transferProgressSender(e, token)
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

  handle('mocks:status', () => mockStatus())
  handle('mocks:start', async (_e, count: number, port: number, password: string) => {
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
  handle('mocks:stop', async () => {
    await stopMocks()
    return mockStatus()
  })

  handle('checks:all', () => checks.all())
  handle('checks:run', (_e, id?: string) => {
    requireUnlocked()
    return id ? checks.runDevice(id) : checks.runAll()
  })
  handle('checks:probe', (_e, id: string, check: CoreCheck) => {
    requireUnlocked()
    return checks.probe(id, check)
  })
  handle('checks:test', (_e, id: string, check: CoreCheck) => {
    requireUnlocked()
    return checks.test(id, check)
  })

  handle('actions:all', () => actions.all())
  handle('actions:run', (_e, deviceId: string, actionId: string, params?: Record<string, string>) => {
    requireUnlocked()
    actions.run(deviceId, actionId, params ?? {})
  })
  handle('actions:test', (_e, deviceId: string, action: Action, params?: Record<string, string>) => {
    requireUnlocked()
    return actions.test(deviceId, action, params ?? {})
  })
  handle('actions:stop', (_e, runId: string) => actions.stop(runId))
  handle('functions:test', (_e, deviceId: string, fn: JsFunction, args: Record<string, string>, strict?: boolean) => {
    requireUnlocked()
    return functions.test(deviceId, fn, args ?? {}, !!strict)
  })
  handle('history:get', (_e, kind: UsageKind, id: string) => {
    requireUnlocked()
    return history.get(kind, id)
  })

  handle('campaigns:all', () => {
    requireUnlocked()
    return campaigns.all()
  })
  handle('campaigns:save', (_e, list: Campaign[]) => {
    requireUnlocked()
    const saved = campaigns.save(list)
    broadcast('campaigns:saved', saved)
    return saved
  })

  /** While dragging a device tab: stay / merge / detach under the cursor (also highlights the merge target). */
  handle('tabs:target', (e): TabDropKind => {
    const source = e.window()
    if (!source) return 'stay'
    const { kind, target } = dropKind(source)
    setMergeHighlight(kind === 'merge' ? (target ?? null) : null)
    return kind
  })
  handle('tabs:dragEnd', () => setMergeHighlight(null))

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

  handle('files:takeSeed', (e, token: string): FileTab[] | null => {
    // Keep the seed until the window closes — React Strict Mode remounts and takes twice.
    const sender = contentsOf(e)
    const fromContents = sender ? pendingFileSeedsByContents.get(sender) : undefined
    if (fromContents) return fromContents.files
    if (typeof token !== 'string' || !token) return null
    return pendingFileSeeds.get(token)?.files ?? null
  })

  /** Drop a dragged device tab: merge into another window under the cursor, or open a new one (no home tab). */
  handle('tabs:drop', (e, tabId: string, park?: DeviceTabPark): 'stay' | 'moved' | 'detached' => {
    requireUnlocked()
    setMergeHighlight(null)
    const source = e.window()
    if (!source || typeof tabId !== 'string' || !tabId) return 'stay'
    const deviceId = park?.deviceId || tabId
    const { kind, target } = dropKind(source)
    if (kind === 'stay') return 'stay'

    const packed: DeviceTabPark = { ...park, deviceId, tabId }
    if (packed.shellSessionId) manager.parkShell(packed.shellSessionId)

    if (kind === 'merge' && target) {
      pendingDeviceParks.set(tabId, packed)
      target.webContents.send('tabs:accept', tabId, packed)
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
      tabs: [tabToken(tabId, deviceId)],
      activeTab: tabId,
      home: false,
      deviceParks: [packed],
      x,
      y,
      width,
      height
    }).focus()
    return 'detached'
  })

  handle('tabs:takeDevicePark', (e, tabId: string): DeviceTabPark | null => {
    if (typeof tabId !== 'string' || !tabId) return null
    const sender = contentsOf(e)
    const fromContents = sender
      ? pendingDeviceParksByContents.get(sender)?.find((p) => parkKey(p) === tabId)
      : undefined
    if (fromContents) return fromContents
    const park = pendingDeviceParks.get(tabId) ?? null
    if (park) pendingDeviceParks.delete(tabId)
    return park
  })

  /** Drop a dragged file tab: merge into another window, or open a new one (no home tab). */
  handle(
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
    const source = e.window()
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
  handle('files:popOut', (e, file: { deviceId?: string; path?: string; name?: string; size?: number }) => {
    requireUnlocked()
    const tab = asFileTab(file)
    if (!tab) throw new Error('Invalid file')
    const source = e.window()
    const from = source?.getBounds() ?? { x: 80, y: 80, width: 1100, height: 800 }
    const display = screen.getDisplayNearestPoint({ x: from.x, y: from.y })
    const work = display.workArea
    const width = from.width
    const height = from.height
    const x = Math.min(Math.max(work.x, from.x + 36), work.x + work.width - Math.min(width, 400))
    const y = Math.min(Math.max(work.y, from.y + 36), work.y + work.height - Math.min(height, 300))
    createWindow({ home: false, files: [tab], activeFile: tab.id, x, y, width, height }).focus()
  })

  handle('campaigns:run', (_e, target: CampaignCells) => {
    requireUnlocked()
    campaigns.run(target)
  })
  handle('campaigns:fix', (_e, target: CampaignCells, params?: Record<string, string>) => {
    requireUnlocked()
    campaigns.fix(target, params ?? {})
  })
  handle('campaigns:stop', (_e, id: string, tableId: string) => campaigns.stop(id, tableId))
  handle('campaigns:clear', (_e, id: string, tableId: string, cells?: CampaignCells['cells']) => {
    requireUnlocked()
    campaigns.clear(id, tableId, cells)
  })

  handle('status:all', () => manager.statuses())
  handle('device:exec', (_e, id: string, command: string, sudo?: boolean) => manager.exec(id, command, sudo))
  handle('device:forgetHostKey', (_e, id: string) => manager.forgetHostKey(id))

  handle('shell:open', (e, id: string, cols: number, rows: number) => {
    const owner = e
    let sessionId = ''
    const sink: OwnedSink = {
      owner,
      onData: (data) => !owner.destroyed() && owner.send('shell:data', sessionId, data),
      onExit: (reason) => !owner.destroyed() && owner.send('shell:exit', sessionId, reason)
    }
    return manager.openShell(id, cols, rows, sink).then((sid) => (sessionId = sid))
  })
  handle('shell:park', (_e, sid: string, epoch?: number) => manager.parkShell(sid, epoch))
  handle('shell:adopt', (e, sid: string, cols: number, rows: number) => {
    const owner = e
    const sink: OwnedSink = {
      owner,
      onData: (data) => !owner.destroyed() && owner.send('shell:data', sid, data),
      onExit: (reason) => !owner.destroyed() && owner.send('shell:exit', sid, reason)
    }
    const epoch = manager.adoptShell(sid, sink)
    if (epoch) manager.resizeShell(sid, cols, rows)
    return epoch
  })
  handle('shell:has', (_e, sid: string) => manager.hasShell(sid))
  handle('shell:closeParked', (_e, sid: string) => manager.closeParkedShell(sid))
  onSend('shell:write', (_e, sid: string, data: string) => manager.writeShell(sid, data))
  onSend('shell:resize', (_e, sid: string, cols: number, rows: number) => manager.resizeShell(sid, cols, rows))
  // invoke (not send) so unmount can await and Strict Mode remount won't race a late close.
  handle('shell:close', (e, sid: string) => manager.closeShell(sid, { owner: e }))

  handle('app:openConfigFolder', () => shell.openPath(configDir()))
  handle('app:checksFilePath', () => checksFilePath())
  handle('app:showChecksFile', () => {
    const file = checksFilePath()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else void shell.openPath(path.dirname(file))
  })
  handle('app:pickKeyFile', async (e) => {
    const res = await openDialog(e, {
      title: 'Select SSH private key',
      defaultPath: path.join(app.getPath('home'), '.ssh'),
      properties: ['openFile', 'showHiddenFiles']
    })
    return res.canceled ? null : res.filePaths[0]
  })
  handle('app:openLocalPath', async (_e, p: string) => {
    const error = await shell.openPath(p)
    if (error) throw new Error(error)
  })
  handle('app:pickLocalPath', async (e, mode: 'file' | 'folder') => {
    const res = await openDialog(e, {
      title: mode === 'file' ? 'Select a file' : 'Select a folder',
      properties: [mode === 'file' ? 'openFile' : 'openDirectory', 'createDirectory']
    })
    return res.canceled ? null : res.filePaths[0]
  })
  handle('catalog:export', async (e) => {
    requireUnlocked()
    const win = e.window()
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
  handle('catalog:read', async (e) => {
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
  handle('catalog:exportText', () => {
    requireUnlocked()
    return catalogExportJson(getPublicConfig())
  })
  handle('web:status', () => webStatus())
}

app.setName(APP_NAME)
useDataDir()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())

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
    ensureTray()
    createWindow()
    const config = getPublicConfig()
    if (config.webServer) {
      void applyWebServer(true, config.webPort, webHost()).catch((err) => {
        console.error('Web server:', (err as Error).message)
      })
    }
  })

  // Closing the main window hides it. The process stays for the tray and the web server.
  app.on('window-all-closed', () => undefined)
  app.on('before-quit', () => {
    quitting = true
    lock()
  })
  app.on('will-quit', () => {
    tray?.destroy()
    tray = null
    history.flush()
    campaigns.flush()
    void stopMocks()
    void stopWebServer()
    fs.rmSync(path.join(app.getPath('temp'), 'corral-drag'), { recursive: true, force: true })
    fs.rmSync(path.join(app.getPath('temp'), 'corral-web'), { recursive: true, force: true })
  })
}
