import { decodeRpc, encodeRpc } from '../../shared/rpcJson'
import type { AppApi, TransferProgress } from '../../shared/types'

type Listener = (...args: unknown[]) => void

let socket: WebSocket | null = null
let seq = 0
const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
const listeners = new Map<string, Set<Listener>>()
let connecting: Promise<void> | null = null

function emit(channel: string, args: unknown[]): void {
  for (const cb of listeners.get(channel) ?? []) cb(...args)
}

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const set = listeners.get(channel) ?? new Set<Listener>()
  set.add(cb as Listener)
  listeners.set(channel, set)
  return () => set.delete(cb as Listener)
}

async function apiJson(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(path, { credentials: 'same-origin', ...init })
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(body.error || res.statusText)
  return body
}

function connect(): Promise<void> {
  if (socket && socket.readyState === WebSocket.OPEN) return Promise.resolve()
  if (connecting) return connecting
  connecting = new Promise((resolve, reject) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/api/ws`)
    socket = ws
    ws.onopen = () => {
      connecting = null
      resolve()
    }
    ws.onerror = () => {
      connecting = null
      reject(new Error('Could not connect to Corral.'))
    }
    ws.onclose = () => {
      socket = null
      connecting = null
      for (const wait of pending.values()) wait.reject(new Error('Connection closed'))
      pending.clear()
    }
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number
        ok?: boolean
        result?: unknown
        error?: string
        type?: string
        channel?: string
        args?: unknown[]
      }
      if (msg.type === 'event' && msg.channel) {
        emit(msg.channel, (decodeRpc(msg.args ?? []) as unknown[]) ?? [])
        return
      }
      if (typeof msg.id !== 'number') return
      const wait = pending.get(msg.id)
      if (!wait) return
      pending.delete(msg.id)
      if (msg.ok) wait.resolve(decodeRpc(msg.result))
      else wait.reject(new Error(msg.error || 'Request failed'))
    }
  })
  return connecting
}

async function invoke<T>(method: string, args: unknown[] = []): Promise<T> {
  await connect()
  const ws = socket
  if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('Could not connect to Corral.')
  const id = ++seq
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (v) => resolve(v as T), reject })
    ws.send(JSON.stringify({ id, method, args: encodeRpc(args) }))
  })
}

function send(method: string, args: unknown[]): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return
  socket.send(JSON.stringify({ type: 'send', method, args: encodeRpc(args) }))
}

async function ensureSession(): Promise<boolean> {
  try {
    await connect()
    return true
  } catch {
    return false
  }
}

function pickBrowserFile(accept?: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (accept) input.accept = accept
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}

function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function downloadOne(deviceId: string, remotePath: string, onProgress?: (p: TransferProgress) => void): Promise<number> {
  const res = await fetch(`/api/download?device=${encodeURIComponent(deviceId)}&path=${encodeURIComponent(remotePath)}`, {
    credentials: 'same-origin'
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error || 'Download failed')
  }
  const total = Number(res.headers.get('Content-Length') || 0)
  const reader = res.body?.getReader()
  const chunks: Uint8Array[] = []
  let done = 0
  if (reader) {
    for (;;) {
      const { value, done: end } = await reader.read()
      if (end) break
      if (value) {
        chunks.push(value)
        done += value.length
        onProgress?.({ bytesDone: done, bytesTotal: total || done, filesDone: 0, filesTotal: 1 })
      }
    }
  }
  const disp = res.headers.get('Content-Disposition') || ''
  const starred = /filename\*=UTF-8''([^;]+)/i.exec(disp)?.[1]
  const quoted = /filename="([^"]+)"/.exec(disp)?.[1]
  const name = (starred ? decodeURIComponent(starred) : quoted) || remotePath.split('/').filter(Boolean).pop() || 'download'
  downloadBlob(name, new Blob(chunks as BlobPart[]))
  onProgress?.({ bytesDone: done, bytesTotal: done, filesDone: 1, filesTotal: 1 })
  return done
}

let readToken = 0
let transferToken = 0

function withTransferProgress<T>(
  onProgress: ((p: TransferProgress) => void) | undefined,
  run: (token?: number) => Promise<T>
): Promise<T> {
  if (!onProgress) return run()
  const token = ++transferToken
  const off = subscribe<[number, TransferProgress]>('files:transferProgress', (t, p) => t === token && onProgress(p))
  return run(token).finally(off)
}

/** Installs `window.api` so the same UI can run in Chrome. */
export function installWebApi(): void {
  document.documentElement.classList.add('web')
  window.corralWeb = true
  document.addEventListener('contextmenu', (e) => e.preventDefault())

  const api: AppApi = {
    vaultState: async () => {
      if (await ensureSession()) return invoke('vault:state')
      const state = (await apiJson('/api/vault')) as { exists: boolean }
      return { exists: state.exists, unlocked: false }
    },
    createVault: async (master) => {
      await apiJson('/api/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ master })
      })
      await connect()
    },
    unlockVault: async (master) => {
      try {
        await apiJson('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ master })
        })
        await connect()
        return true
      } catch {
        return false
      }
    },
    lockVault: async () => {
      try {
        await invoke('vault:lock')
      } catch {
        // Lock closes this tab's socket after the vault is locked.
      }
      socket?.close()
      socket = null
    },
    changeMaster: (current, next) => invoke('vault:change', [current, next]),
    verifyMaster: (master) => invoke('vault:verify', [master]),
    resetVault: async () => {
      throw new Error('Reset the master password from the Corral app on this PC.')
    },
    getConfig: () => invoke('config:get'),
    saveConfig: (config) => invoke('config:save', [config]),
    onConfig: (cb) => subscribe('config:update', cb),
    onLocked: (cb) => subscribe('vault:locked', cb),
    onUnlocked: (cb) => subscribe('vault:unlocked', cb),
    previewDeviceTabDrop: async () => 'stay',
    dropDeviceTab: async () => 'stay',
    dropFileTab: async () => 'stay',
    endDeviceTabDrag: async () => undefined,
    onAcceptDeviceTab: (cb) => subscribe('tabs:accept', cb),
    onAcceptFileTab: (cb) => subscribe('tabs:acceptFile', cb),
    onTabHighlight: (cb) => subscribe('tabs:highlight', cb),
    popOutFile: async () => undefined,
    takeFileSeed: async () => null,
    onSeedFiles: (cb) => subscribe('tabs:seedFiles', cb),
    takeDevicePark: async () => null,
    onDevicePark: (cb) => subscribe('tabs:devicePark', cb),
    parkShell: (sid, epoch) => invoke('shell:park', [sid, epoch]),
    adoptShell: (sid, cols, rows) => invoke('shell:adopt', [sid, cols, rows]),
    hasShell: (sid) => invoke('shell:has', [sid]),
    closeParkedShell: (sid) => invoke('shell:closeParked', [sid]),
    getStatuses: () => invoke('status:all'),
    onStatus: (cb) => subscribe('status:update', cb),
    exec: (id, command, sudo) => invoke('device:exec', [id, command, sudo]),
    getCheckResults: () => invoke('checks:all'),
    onCheckResults: (cb) => subscribe('checks:update', cb),
    runChecks: (id) => invoke('checks:run', [id]),
    probeCheck: (id, check) => invoke('checks:probe', [id, check]),
    testCheck: (id, check) => invoke('checks:test', [id, check]),
    runAction: (deviceId, actionId, params) => invoke('actions:run', [deviceId, actionId, params]),
    testAction: (deviceId, action, params) => invoke('actions:test', [deviceId, action, params]),
    stopAction: (runId) => invoke('actions:stop', [runId]),
    getActionRuns: () => invoke('actions:all'),
    onActionRun: (cb) => subscribe('actions:update', cb),
    testFunction: (deviceId, fn, args, strict) => invoke('functions:test', [deviceId, fn, args, strict]),
    getHistory: (kind, id) => invoke('history:get', [kind, id]),
    mockStatus: () => invoke('mocks:status'),
    startMocks: (count, port, password) => invoke('mocks:start', [count, port, password]),
    stopMocks: () => invoke('mocks:stop'),
    onHistory: (cb) => subscribe('history:update', cb),
    getCampaigns: () => invoke('campaigns:all'),
    saveCampaigns: (list) => invoke('campaigns:save', [list]),
    runCampaign: (target) => invoke('campaigns:run', [target]),
    fixCampaignCell: (target, params) => invoke('campaigns:fix', [target, params]),
    stopCampaign: (id, tableId) => invoke('campaigns:stop', [id, tableId]),
    clearCampaign: (id, tableId, cells) => invoke('campaigns:clear', [id, tableId, cells]),
    onCampaign: (cb) => subscribe('campaigns:update', cb),
    onCampaignsSaved: (cb) => subscribe('campaigns:saved', cb),
    forgetHostKey: (id) => invoke('device:forgetHostKey', [id]),
    listFiles: (id, dir) => invoke('files:list', [id, dir]),
    downloadFiles: async (id, remotePaths, onProgress) => {
      let bytes = 0
      for (const p of remotePaths) bytes += await downloadOne(id, p, onProgress)
      return { dir: 'Downloads', files: remotePaths.length, bytes }
    },
    dragFiles: async (id, remotePaths, onProgress) => {
      await api.downloadFiles(id, remotePaths, onProgress)
    },
    renameFile: (id, from, to) => invoke('files:rename', [id, from, to]),
    removeFiles: (id, remotePaths) => invoke('files:remove', [id, remotePaths]),
    readRemoteFile: async (id, p, maxBytes, onProgress) => {
      if (!onProgress) return invoke('files:read', [id, p, maxBytes])
      const token = ++readToken
      const off = subscribe<[number, number, number]>('files:readProgress', (t, done, total) => t === token && onProgress(done, total))
      try {
        return await invoke('files:read', [id, p, maxBytes, token])
      } finally {
        off()
      }
    },
    writeRemoteFile: (id, p, data, expectMtime) => invoke('files:write', [id, p, data, expectMtime]),
    uploadFiles: (id, remoteDir, localPaths, onProgress) =>
      withTransferProgress(onProgress, (token) => invoke('files:upload', [id, remoteDir, localPaths, token])),
    uploadBrowserFiles: async (id, remoteDir, files, onProgress) => {
      const body = new FormData()
      for (const item of files) {
        if (item.file) body.append('files', item.file, item.path)
        else body.append('files', new Blob([]), item.path.endsWith('/') ? item.path : `${item.path}/`)
      }
      const payload = files.filter((item) => item.file)
      onProgress?.({
        bytesDone: 0,
        bytesTotal: payload.reduce((n, item) => n + (item.file?.size ?? 0), 0),
        filesDone: 0,
        filesTotal: payload.length
      })
      const res = await fetch(`/api/upload?device=${encodeURIComponent(id)}&dir=${encodeURIComponent(remoteDir)}`, {
        method: 'POST',
        credentials: 'same-origin',
        body
      })
      const result = (await res.json().catch(() => ({}))) as { files?: number; bytes?: number; error?: string }
      if (!res.ok) throw new Error(result.error || 'Upload failed')
      onProgress?.({
        bytesDone: result.bytes ?? 0,
        bytesTotal: result.bytes ?? 0,
        filesDone: result.files ?? payload.length,
        filesTotal: result.files ?? payload.length
      })
      return { files: result.files ?? payload.length, bytes: result.bytes ?? 0 }
    },
    pathForFile: () => '',
    openLocalPath: async () => undefined,
    openShell: (id, cols, rows) => invoke('shell:open', [id, cols, rows]),
    writeShell: (sid, data) => send('shell:write', [sid, data]),
    resizeShell: (sid, cols, rows) => send('shell:resize', [sid, cols, rows]),
    closeShell: (sid) => invoke('shell:close', [sid]),
    onShellData: (cb) => subscribe('shell:data', cb),
    onShellExit: (cb) => subscribe('shell:exit', cb),
    openConfigFolder: async () => undefined,
    pickKeyFile: async () => {
      const file = await pickBrowserFile()
      if (!file) return null
      const res = await fetch(`/api/local-file?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'same-origin',
        body: await file.arrayBuffer()
      })
      const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string }
      if (!res.ok || !body.path) throw new Error(body.error || 'Could not read the key file')
      return body.path
    },
    pickLocalPath: async (mode) => {
      if (mode === 'folder') {
        const typed = prompt('Folder path on the PC running Corral:')
        return typed?.trim() || null
      }
      const file = await pickBrowserFile()
      if (!file) return null
      const res = await fetch(`/api/local-file?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'same-origin',
        body: await file.arrayBuffer()
      })
      const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string }
      if (!res.ok || !body.path) throw new Error(body.error || 'Could not read the file')
      return body.path
    },
    exportCatalog: async () => {
      const text = await invoke<string>('catalog:exportText')
      downloadBlob('corral-catalog.json', new Blob([text], { type: 'application/json' }))
      return 'corral-catalog.json'
    },
    readCatalogFile: async () => {
      const file = await pickBrowserFile('.json,application/json')
      if (!file) return null
      return { name: file.name, text: await file.text() }
    },
    checksFilePath: () => invoke('app:checksFilePath'),
    showChecksFile: async () => undefined,
    webStatus: () => invoke('web:status')
  }

  window.api = api
}
