import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { ActionRun, DeviceChecks, DeviceStatus, JetsonApi, UsageKind } from '../shared/types'

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

let readToken = 0

const api: JetsonApi = {
  vaultState: () => ipcRenderer.invoke('vault:state'),
  createVault: (master) => ipcRenderer.invoke('vault:create', master),
  unlockVault: (master) => ipcRenderer.invoke('vault:unlock', master),
  lockVault: () => ipcRenderer.invoke('vault:lock'),
  changeMaster: (current, next) => ipcRenderer.invoke('vault:change', current, next),
  resetVault: () => ipcRenderer.invoke('vault:reset'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  getStatuses: () => ipcRenderer.invoke('status:all'),
  onStatus: (cb) => subscribe<[DeviceStatus]>('status:update', cb),
  exec: (id, command, sudo) => ipcRenderer.invoke('device:exec', id, command, sudo),
  getCheckResults: () => ipcRenderer.invoke('checks:all'),
  onCheckResults: (cb) => subscribe<[DeviceChecks]>('checks:update', cb),
  runChecks: (id) => ipcRenderer.invoke('checks:run', id),
  probeCheck: (id, check) => ipcRenderer.invoke('checks:probe', id, check),
  runAction: (deviceId, actionId, params) => ipcRenderer.invoke('actions:run', deviceId, actionId, params),
  stopAction: (runId) => ipcRenderer.invoke('actions:stop', runId),
  getActionRuns: () => ipcRenderer.invoke('actions:all'),
  onActionRun: (cb) => subscribe<[ActionRun]>('actions:update', cb),
  testFunction: (deviceId, fn, args, strict) => ipcRenderer.invoke('functions:test', deviceId, fn, args, strict),
  getHistory: (kind, id) => ipcRenderer.invoke('history:get', kind, id),
  mockStatus: () => ipcRenderer.invoke('mocks:status'),
  startMocks: (count, port, password) => ipcRenderer.invoke('mocks:start', count, port, password),
  stopMocks: () => ipcRenderer.invoke('mocks:stop'),
  onHistory: (cb) => subscribe<[UsageKind, string]>('history:update', cb),
  forgetHostKey: (id) => ipcRenderer.invoke('device:forgetHostKey', id),
  listFiles: (id, dir) => ipcRenderer.invoke('files:list', id, dir),
  downloadFiles: (id, remotePaths) => ipcRenderer.invoke('files:download', id, remotePaths),
  dragFiles: (id, remotePaths) => ipcRenderer.invoke('files:drag', id, remotePaths),
  renameFile: (id, from, to) => ipcRenderer.invoke('files:rename', id, from, to),
  readRemoteFile: async (id, p, maxBytes, onProgress) => {
    if (!onProgress) return ipcRenderer.invoke('files:read', id, p, maxBytes)
    const token = ++readToken
    const off = subscribe<[number, number, number]>('files:readProgress', (t, done, total) => t === token && onProgress(done, total))
    try {
      return await ipcRenderer.invoke('files:read', id, p, maxBytes, token)
    } finally {
      off()
    }
  },
  writeRemoteFile: (id, p, data, expectMtime) => ipcRenderer.invoke('files:write', id, p, data, expectMtime),
  uploadFiles: (id, remoteDir, localPaths) => ipcRenderer.invoke('files:upload', id, remoteDir, localPaths),
  pathForFile: (file) => webUtils.getPathForFile(file),
  openLocalPath: (p) => ipcRenderer.invoke('app:openLocalPath', p),
  openShell: (id, cols, rows) => ipcRenderer.invoke('shell:open', id, cols, rows),
  writeShell: (sid, data) => ipcRenderer.send('shell:write', sid, data),
  resizeShell: (sid, cols, rows) => ipcRenderer.send('shell:resize', sid, cols, rows),
  closeShell: (sid) => ipcRenderer.send('shell:close', sid),
  onShellData: (cb) => subscribe<[string, string]>('shell:data', cb),
  onShellExit: (cb) => subscribe<[string, string]>('shell:exit', cb),
  openConfigFolder: () => ipcRenderer.invoke('app:openConfigFolder'),
  pickKeyFile: () => ipcRenderer.invoke('app:pickKeyFile'),
  pickLocalPath: (mode) => ipcRenderer.invoke('app:pickLocalPath', mode),
  checksFilePath: () => ipcRenderer.invoke('app:checksFilePath'),
  showChecksFile: () => ipcRenderer.invoke('app:showChecksFile')
}

contextBridge.exposeInMainWorld('api', api)
