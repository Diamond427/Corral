import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DeviceChecks, DeviceStatus, JetsonApi } from '../shared/types'

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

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
  reconnect: (id) => ipcRenderer.invoke('device:reconnect', id),
  forgetHostKey: (id) => ipcRenderer.invoke('device:forgetHostKey', id),
  openShell: (id, cols, rows) => ipcRenderer.invoke('shell:open', id, cols, rows),
  writeShell: (sid, data) => ipcRenderer.send('shell:write', sid, data),
  resizeShell: (sid, cols, rows) => ipcRenderer.send('shell:resize', sid, cols, rows),
  closeShell: (sid) => ipcRenderer.send('shell:close', sid),
  onShellData: (cb) => subscribe<[string, string]>('shell:data', cb),
  onShellExit: (cb) => subscribe<[string, string]>('shell:exit', cb),
  openConfigFolder: () => ipcRenderer.invoke('app:openConfigFolder'),
  pickKeyFile: () => ipcRenderer.invoke('app:pickKeyFile'),
  saveJsonFile: (name, content) => ipcRenderer.invoke('app:saveJson', name, content),
  openJsonFile: () => ipcRenderer.invoke('app:openJson')
}

contextBridge.exposeInMainWorld('api', api)
