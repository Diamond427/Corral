import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  ActionRun,
  AppConfig,
  Campaign,
  DeviceChecks,
  DeviceStatus,
  AppApi,
  DeviceTabPark,
  FileTab,
  TransferProgress,
  UsageKind
} from '../shared/types'

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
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

const api: AppApi = {
  vaultState: () => ipcRenderer.invoke('vault:state'),
  createVault: (master) => ipcRenderer.invoke('vault:create', master),
  unlockVault: (master) => ipcRenderer.invoke('vault:unlock', master),
  lockVault: () => ipcRenderer.invoke('vault:lock'),
  changeMaster: (current, next) => ipcRenderer.invoke('vault:change', current, next),
  verifyMaster: (master) => ipcRenderer.invoke('vault:verify', master),
  resetVault: () => ipcRenderer.invoke('vault:reset'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  onConfig: (cb) => subscribe<[AppConfig]>('config:update', cb),
  onLocked: (cb) => subscribe('vault:locked', cb),
  onUnlocked: (cb) => subscribe('vault:unlocked', cb),
  previewDeviceTabDrop: () => ipcRenderer.invoke('tabs:target'),
  dropDeviceTab: (tabId, park) => ipcRenderer.invoke('tabs:drop', tabId, park),
  dropFileTab: (file) => ipcRenderer.invoke('tabs:dropFile', file),
  endDeviceTabDrag: () => ipcRenderer.invoke('tabs:dragEnd'),
  onAcceptDeviceTab: (cb) => subscribe<[string, DeviceTabPark | undefined]>('tabs:accept', cb),
  onAcceptFileTab: (cb) => subscribe<[FileTab]>('tabs:acceptFile', cb),
  onTabHighlight: (cb) => subscribe<[boolean]>('tabs:highlight', cb),
  popOutFile: (file) => ipcRenderer.invoke('files:popOut', file),
  takeFileSeed: (token) => ipcRenderer.invoke('files:takeSeed', token),
  onSeedFiles: (cb) => subscribe<[FileTab[], string | null]>('tabs:seedFiles', cb),
  takeDevicePark: (tabId) => ipcRenderer.invoke('tabs:takeDevicePark', tabId),
  onDevicePark: (cb) => subscribe<[DeviceTabPark]>('tabs:devicePark', cb),
  getStatuses: () => ipcRenderer.invoke('status:all'),
  onStatus: (cb) => subscribe<[DeviceStatus]>('status:update', cb),
  exec: (id, command, sudo) => ipcRenderer.invoke('device:exec', id, command, sudo),
  getCheckResults: () => ipcRenderer.invoke('checks:all'),
  onCheckResults: (cb) => subscribe<[DeviceChecks]>('checks:update', cb),
  runChecks: (id) => ipcRenderer.invoke('checks:run', id),
  probeCheck: (id, check) => ipcRenderer.invoke('checks:probe', id, check),
  testCheck: (id, check) => ipcRenderer.invoke('checks:test', id, check),
  runAction: (deviceId, actionId, params) => ipcRenderer.invoke('actions:run', deviceId, actionId, params),
  testAction: (deviceId, action, params) => ipcRenderer.invoke('actions:test', deviceId, action, params),
  stopAction: (runId) => ipcRenderer.invoke('actions:stop', runId),
  getActionRuns: () => ipcRenderer.invoke('actions:all'),
  onActionRun: (cb) => subscribe<[ActionRun]>('actions:update', cb),
  testFunction: (deviceId, fn, args, strict) => ipcRenderer.invoke('functions:test', deviceId, fn, args, strict),
  getHistory: (kind, id) => ipcRenderer.invoke('history:get', kind, id),
  mockStatus: () => ipcRenderer.invoke('mocks:status'),
  startMocks: (count, port, password) => ipcRenderer.invoke('mocks:start', count, port, password),
  stopMocks: () => ipcRenderer.invoke('mocks:stop'),
  onHistory: (cb) => subscribe<[UsageKind, string]>('history:update', cb),
  getCampaigns: () => ipcRenderer.invoke('campaigns:all'),
  saveCampaigns: (list) => ipcRenderer.invoke('campaigns:save', list),
  runCampaign: (target) => ipcRenderer.invoke('campaigns:run', target),
  fixCampaignCell: (target, params) => ipcRenderer.invoke('campaigns:fix', target, params),
  stopCampaign: (id, tableId) => ipcRenderer.invoke('campaigns:stop', id, tableId),
  clearCampaign: (id, tableId, cells) => ipcRenderer.invoke('campaigns:clear', id, tableId, cells),
  onCampaign: (cb) => subscribe<[Campaign]>('campaigns:update', cb),
  onCampaignsSaved: (cb) => subscribe<[Campaign[]]>('campaigns:saved', cb),
  forgetHostKey: (id) => ipcRenderer.invoke('device:forgetHostKey', id),
  listFiles: (id, dir) => ipcRenderer.invoke('files:list', id, dir),
  downloadFiles: (id, remotePaths, onProgress) =>
    withTransferProgress(onProgress, (token) => ipcRenderer.invoke('files:download', id, remotePaths, token)),
  dragFiles: (id, remotePaths, onProgress) =>
    withTransferProgress(onProgress, (token) => ipcRenderer.invoke('files:drag', id, remotePaths, token)),
  renameFile: (id, from, to) => ipcRenderer.invoke('files:rename', id, from, to),
  removeFiles: (id, remotePaths) => ipcRenderer.invoke('files:remove', id, remotePaths),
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
  uploadFiles: (id, remoteDir, localPaths, onProgress) =>
    withTransferProgress(onProgress, (token) => ipcRenderer.invoke('files:upload', id, remoteDir, localPaths, token)),
  uploadBrowserFiles: async () => {
    throw new Error('Use Upload in the Corral app.')
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  openLocalPath: (p) => ipcRenderer.invoke('app:openLocalPath', p),
  openShell: (id, cols, rows) => ipcRenderer.invoke('shell:open', id, cols, rows),
  parkShell: (sid, epoch) => ipcRenderer.invoke('shell:park', sid, epoch),
  adoptShell: (sid, cols, rows) => ipcRenderer.invoke('shell:adopt', sid, cols, rows),
  hasShell: (sid) => ipcRenderer.invoke('shell:has', sid),
  closeParkedShell: (sid) => ipcRenderer.invoke('shell:closeParked', sid),
  writeShell: (sid, data) => ipcRenderer.send('shell:write', sid, data),
  resizeShell: (sid, cols, rows) => ipcRenderer.send('shell:resize', sid, cols, rows),
  closeShell: (sid) => ipcRenderer.invoke('shell:close', sid),
  onShellData: (cb) => subscribe<[string, string]>('shell:data', cb),
  onShellExit: (cb) => subscribe<[string, string]>('shell:exit', cb),
  openConfigFolder: () => ipcRenderer.invoke('app:openConfigFolder'),
  pickKeyFile: () => ipcRenderer.invoke('app:pickKeyFile'),
  pickLocalPath: (mode) => ipcRenderer.invoke('app:pickLocalPath', mode),
  exportCatalog: () => ipcRenderer.invoke('catalog:export'),
  readCatalogFile: () => ipcRenderer.invoke('catalog:read'),
  checksFilePath: () => ipcRenderer.invoke('app:checksFilePath'),
  showChecksFile: () => ipcRenderer.invoke('app:showChecksFile'),
  webStatus: () => ipcRenderer.invoke('web:status')
}

contextBridge.exposeInMainWorld('api', api)
if (process.env.JM_SELFTEST) contextBridge.exposeInMainWorld('jmSelftest', true)
