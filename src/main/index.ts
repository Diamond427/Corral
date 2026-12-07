import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell, type NativeImage, type WebContents } from 'electron'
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
  JsFunction,
  MockStatus,
  UsageKind,
  VaultState
} from '../shared/types'
import { ActionRunner } from './actions'
import { CampaignRunner } from './campaigns'
import { CheckRunner } from './checks'
import { getPublicConfig, loadConfig, saveConfig } from './config'
import { DeviceManager, type ShellSink } from './devices'
import { FunctionRunner } from './functions'
import { History } from './history'
import { APP_NAME, checksFilePath, configDir, useDataDir } from './paths'
import { download, listDir, readHead, renameRemote, sftpPath, upload, writeRemote } from './transfer'
import { changeMaster, createVault, isUnlocked, lockVault, resetVault, unlockVault, vaultExists, verifyMaster } from './vault'

let mainWindow: BrowserWindow | null = null
/** Set by a right master password; the next config save may turn expert mode on (and uses it up). */
let expertGranted = false

const manager = new DeviceManager((status: DeviceStatus) => {
  checks.onStatus(status)
  mainWindow?.webContents.send('status:update', status)
})

const history = new History((kind, id) => mainWindow?.webContents.send('history:update', kind, id))

const exec = (id: string, command: string, sudo: boolean, timeoutMs: number): ReturnType<DeviceManager['exec']> =>
  manager.exec(id, command, sudo, timeoutMs)
const functions = new FunctionRunner(exec)

const checks = new CheckRunner(
  { exec, functions },
  (result) => mainWindow?.webContents.send('checks:update', result),
  (device, results, startedAt) => history.recordChecks(device, results, startedAt)
)

const actions = new ActionRunner(manager, functions, (run) => mainWindow?.webContents.send('actions:update', run), history)

const campaigns = new CampaignRunner(
  { runner: { exec, functions }, actions, history, statuses: () => manager.statuses() },
  (campaign) => mainWindow?.webContents.send('campaigns:update', campaign)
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

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 560,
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

  const contents = mainWindow.webContents
  contents.on('preload-error', (_e, preloadPath, error) => console.error(`Preload failed (${preloadPath}):`, error))
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('render-process-gone', () => manager.closeShellsWhere((s) => (s as OwnedSink).owner === contents))
  contents.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) manager.closeShellsWhere((s) => (s as OwnedSink).owner === contents)
  })
  mainWindow.on('closed', () => {
    manager.closeShellsWhere(() => true)
    mainWindow = null
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

async function downloadAll(id: string, remotePaths: string[], dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  for (const p of remotePaths) {
    const t = await manager.withSftp(id, (sftp) => download(sftp, sftpPath(p), dir, () => {}))
    files += t.files
    bytes += t.bytes
  }
  return { files, bytes }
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
}

function registerIpc(): void {
  ipcMain.handle('vault:state', (): VaultState => ({ exists: vaultExists(), unlocked: isUnlocked() }))
  ipcMain.handle('vault:create', async (_e, master: string) => {
    await createVault(master)
    start()
  })
  ipcMain.handle('vault:unlock', async (_e, master: string) => {
    const ok = await unlockVault(master)
    if (ok) start()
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
    if (request.expertMode && !getPublicConfig().expertMode) {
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
    return saved
  })

  ipcMain.handle('files:list', (_e, id: string, dir: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => listDir(sftp, dir))
  })
  ipcMain.handle('files:download', async (_e, id: string, remotePaths: string[]) => {
    requireUnlocked()
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: remotePaths.length === 1 ? `Save ${path.posix.basename(remotePaths[0])} into folder` : `Save ${remotePaths.length} items into folder`,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dir = res.filePaths[0]
    const t = await downloadAll(id, remotePaths, dir)
    return { dir, ...t }
  })
  ipcMain.handle('files:drag', async (e, id: string, remotePaths: string[]) => {
    requireUnlocked()
    const dir = path.join(dragRoot(), randomUUID())
    await downloadAll(id, remotePaths, dir)
    const files = remotePaths.map((p) => path.join(dir, path.posix.basename(p)))
    const icon = await app.getFileIcon(files[0]).catch(() => null)
    e.sender.startDrag({ file: files[0], files, icon: icon && !icon.isEmpty() ? icon : fallbackDragIcon() })
  })
  ipcMain.handle('files:rename', (_e, id: string, from: string, to: string) => {
    requireUnlocked()
    return manager.withSftp(id, (sftp) => renameRemote(sftp, from, to))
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
  ipcMain.handle('files:upload', async (_e, id: string, remoteDir: string, localPaths?: string[]) => {
    requireUnlocked()
    let paths = localPaths
    if (!paths) {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: `Upload into ${remoteDir}`,
        properties: ['openFile', 'multiSelections']
      })
      if (res.canceled) return null
      paths = res.filePaths
    }
    let files = 0
    let bytes = 0
    for (const p of paths) {
      const t = await manager.withSftp(id, (sftp) => upload(sftp, p, sftpPath(remoteDir), () => {}))
      files += t.files
      bytes += t.bytes
    }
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
    return campaigns.save(list)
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
  ipcMain.on('shell:write', (_e, sid: string, data: string) => manager.writeShell(sid, data))
  ipcMain.on('shell:resize', (_e, sid: string, cols: number, rows: number) => manager.resizeShell(sid, cols, rows))
  ipcMain.on('shell:close', (_e, sid: string) => manager.closeShell(sid))

  ipcMain.handle('app:openConfigFolder', () => shell.openPath(configDir()))
  ipcMain.handle('app:checksFilePath', () => checksFilePath())
  ipcMain.handle('app:showChecksFile', () => {
    const file = checksFilePath()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else void shell.openPath(path.dirname(file))
  })
  ipcMain.handle('app:pickKeyFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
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
  ipcMain.handle('app:pickLocalPath', async (_e, mode: 'file' | 'folder') => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: mode === 'file' ? 'Select a file' : 'Select a folder',
      properties: [mode === 'file' ? 'openFile' : 'openDirectory', 'createDirectory']
    })
    return res.canceled ? null : res.filePaths[0]
  })
}

app.setName(APP_NAME)
useDataDir()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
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
