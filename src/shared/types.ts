/** default: the shared default password; custom: this device's own password; key: SSH private key file. */
export type AuthMethod = 'default' | 'custom' | 'key'

export interface DeviceConfig {
  id: string
  /** Always derived from the host: the last byte of the IP address. */
  name: string
  host: string
  port: number
  /** Empty means use the default username. */
  username: string
  auth: AuthMethod
  privateKeyPath?: string
  /** Write-only from the renderer: set to change the stored password, omit to keep it. */
  password?: string
  /** Read-only for the renderer: whether a custom password is stored in the vault. */
  hasPassword?: boolean
  group?: string
  programId?: string
}

export type ButtonTarget = 'exec' | 'terminal'

export interface CustomButton {
  id: string
  label: string
  command: string
  /** exec: run in the background and show output; terminal: type into the open terminal. */
  target: ButtonTarget
  confirm?: boolean
  /** exec only: run as root, feeding the device's stored password to `sudo -S`. */
  sudo?: boolean
}

export type CoreType = 'checksum' | 'fileCount' | 'fileSize' | 'function' | 'script'
/** cksum: POSIX CRC32, built into Ubuntu and the cheapest to compute. */
export type HashAlgorithm = 'cksum' | 'md5' | 'sha256'
export type CountOperator = 'eq' | 'gte' | 'lte'
export type SizeUnit = 'B' | 'KiB' | 'MiB' | 'GiB'

/** Something actually measured on the device: a check of its own, or part of exactly one group. */
export interface CoreCheck {
  kind: 'core'
  id: string
  /** Required for a check of its own; optional inside a group, where the UI falls back to the type and path. */
  name: string
  type: CoreType
  /** checksum and fileSize: a file, or a directory (every file inside). fileCount: a directory. */
  path: string
  /** Run as root with the device's stored password, for files the login user can't read. */
  sudo?: boolean
  algorithm?: HashAlgorithm
  expectedHash?: string
  /** fileCount, and fileSize on a directory: shell glob such as *.onnx; empty means every file. */
  pattern?: string
  recursive?: boolean
  operator?: CountOperator
  expectedCount?: number
  /** fileSize: in `sizeUnit`; on a directory every matching file must satisfy it. */
  expectedSize?: number
  sizeUnit?: SizeUnit
  /** function: passes unless the function throws or returns false. `path` is unused. */
  functionId?: string
  /** function: argument values by parameter name; empty means the parameter's default. */
  args?: Record<string, string>
  /** script: the body of an async JavaScript function that returns true (pass) or false (fail). `path` is unused. */
  code?: string
  /** script: variables for the code; each one's `default` is its value. */
  params?: ActionParam[]
  /** A check of its own: the action or custom action offered as "Fix" when it fails. */
  fixActionId?: string
  /** Shown on every device's sidebar, even without a program (and besides any program that lists it). */
  common?: boolean
}

/** Includes another check, by id, so it can be shared between checks. */
export interface CheckRef {
  kind: 'ref'
  id: string
  checkId: string
}

export type CheckPart = CoreCheck | CheckRef

/** A named check made of core checks and other checks. Passes when everything inside passes. */
export interface CheckGroup {
  kind: 'group'
  id: string
  name: string
  items: CheckPart[]
  /** The action or custom action offered as "Fix" when it fails. */
  fixActionId?: string
  /** Shown on every device's sidebar, even without a program (and besides any program that lists it). */
  common?: boolean
}

/** An entry on the Checks page. */
export type Check = CoreCheck | CheckGroup

export type CoreActionType = 'upload' | 'command' | 'download'

/** Something an action does to the device. */
export interface CoreAction {
  kind: 'do'
  id: string
  /** Optional; the UI falls back to the type and paths. */
  name: string
  type: CoreActionType
  /** upload: file or folder on this PC. download: folder on this PC; {device} becomes the device name. */
  localPath?: string
  /** upload: folder on the device it is copied into. download: file or folder on the device. */
  remotePath?: string
  command?: string
  /** command: run with sudo. upload/download: copy as root through a temporary folder. */
  sudo?: boolean
  /** command only. */
  timeoutSec?: number
}

/** Runs an existing check; the action stops unless it passes. */
export interface CheckStep {
  kind: 'check'
  id: string
  checkId: string
}

/** Runs another action's steps in its place. */
export interface ActionCall {
  kind: 'call'
  id: string
  actionId: string
}

/** Calls a function; the step fails if it throws or returns false. */
export interface FunctionStep {
  kind: 'fn'
  id: string
  /** Optional; the UI falls back to the function's name. */
  name: string
  functionId: string
  /** By parameter name; `{param}` of the action is replaced. Empty means the parameter's default. */
  args: Record<string, string>
  timeoutSec?: number
}

export type ActionStep = CoreAction | CheckStep | ActionCall | FunctionStep

/**
 * A value asked for before the action runs; `{name}` in commands and paths is replaced with it.
 * Also a function's parameter, available in its code as a variable.
 */
export interface ActionParam {
  id: string
  name: string
  /** Shown in the run dialog; the name when empty. */
  label: string
  default?: string
  required?: boolean
}

/** Steps run in order; the first one that fails stops the rest. */
export interface Action {
  id: string
  name: string
  /** Ask before running. */
  confirm?: boolean
  /** Shown on every device's sidebar, even without a program (and besides any program that lists it). */
  common?: boolean
  params?: ActionParam[]
  steps: ActionStep[]
}

/** JavaScript run on this PC, with access to one device; called from checks and action steps. */
export interface JsFunction {
  id: string
  name: string
  description?: string
  /** Shown on every device's sidebar as a button, even without a program. */
  common?: boolean
  params?: ActionParam[]
  /** The body of an async function; parameters are local variables. */
  code: string
  /** Seconds, when run from its button or as an action step without its own limit; a check always allows 120. */
  timeoutSec?: number
}

/** A trial run from the function dialog. */
export interface FunctionTestResult {
  /** How a check calling it would end. */
  verdict: 'pass' | 'fail' | 'error'
  /** The returned value, as JSON. */
  value?: string
  message?: string
  logs: string
  durationMs: number
}

/** What is installed on a device; its checks and actions are offered on the device screen. */
export interface Program {
  id: string
  name: string
  checkIds: string[]
  actionIds: string[]
}

export type StepState = 'pending' | 'running' | 'pass' | 'fail' | 'skipped'

export interface StepRun {
  label: string
  type: CoreActionType | 'check' | 'function'
  state: StepState
  message?: string
  /** Command output, or the check's core results; trimmed to the end. */
  output?: string
}

export type RunState = 'running' | 'pass' | 'fail' | 'stopped'

export interface ActionRun {
  runId: string
  deviceId: string
  actionId: string
  name: string
  state: RunState
  startedAt: number
  finishedAt?: number
  /** The parameter values it was started with. */
  params?: Record<string, string>
  steps: StepRun[]
  /** Set while a stop is waiting for the current step. */
  stopping?: boolean
  /** A run of an unsaved draft from the action dialog's Test tab: not the device's latest run, not in history. */
  test?: boolean
}

export type CheckState = 'pass' | 'fail' | 'error' | 'running'

export interface CheckResult {
  checkId: string
  state: CheckState
  actual?: string
  message?: string
  at: number
}

export interface DeviceChecks {
  deviceId: string
  results: CheckResult[]
  lastRun?: number
}

export type UsageKind = 'check' | 'action'

/** One run of a check or action on a device, kept in history.json. */
export interface UsageEntry {
  at: number
  deviceId: string
  /** The device name at the time, so entries stay readable after the device is removed. */
  device: string
  state: 'pass' | 'fail' | 'error' | 'stopped'
  message?: string
  /** For a check run as a step of an action: the action's name. */
  via?: string
  tookMs?: number
  /** Action parameter values. */
  params?: Record<string, string>
}

export interface UsageHistory {
  /** Newest first, at most HISTORY_LIMIT. */
  recent: UsageEntry[]
  /** The latest run on each device that still exists, newest first. */
  lastByDevice: UsageEntry[]
}

export const HISTORY_LIMIT = 10

/**
 * A column of a campaign table: a check or an action (or custom action) with the action's parameter values, or a
 * text column (`input`) whose cells the user types into.
 */
export interface CampaignColumn {
  id: string
  kind: UsageKind | 'input'
  /** The check or action; '' for a text column. */
  refId: string
  /** A text column's title. */
  name?: string
  params?: Record<string, string>
}

export type CellState = 'queued' | 'running' | 'pass' | 'fail' | 'error' | 'stopped' | 'skipped'

export interface CampaignCell {
  state: CellState
  /** When it finished (or was queued). */
  at: number
  message?: string
  tookMs?: number
}

/**
 * A table of devices (rows) and checks, actions or text (columns), run cell by cell. Rows and columns whose device
 * or check/action was removed stay stored but are not shown.
 */
export interface CampaignTable {
  id: string
  name: string
  deviceIds: string[]
  columns: CampaignColumn[]
  /** Results by `cellKey(deviceId, columnId)`; owned by the main process (a save from the renderer keeps them). */
  cells: Record<string, CampaignCell>
  /** What was typed into text columns, by `cellKey`. */
  values: Record<string, string>
}

/** A named set of tables; kept in campaigns.json. */
export interface Campaign {
  id: string
  name: string
  tables: CampaignTable[]
}

export const cellKey = (deviceId: string, columnId: string): string => `${deviceId}/${columnId}`

/** Which cells of which table: the target of a campaign run, stop or clear. */
export interface CampaignCells {
  campaignId: string
  tableId: string
  cells: { deviceId: string; columnId: string }[]
}

export interface ProbeResult {
  actual?: string
  error?: string
}

export interface AppConfig {
  pollIntervalMs: number
  /** Show instructions, examples and long placeholders. */
  verbose: boolean
  /** Developer mode: expert mode plus mock devices. Always implies `expertMode`. */
  developerMode: boolean
  /** Shows the Programs, Checks and Actions pages and lets the device screen open checks and actions for editing. */
  expertMode: boolean
  /**
   * Prefer faster SSH ciphers (AES-GCM / ChaCha20) for shells and file transfers. Still encrypted; off uses the
   * library defaults. Default on.
   */
  fastSshCiphers: boolean
  /** Serve the same UI on `webPort` so Chrome can open it. */
  webServer: boolean
  /** TCP port for the web server. Default 8787. */
  webPort: number
  checks: Check[]
  actions: Action[]
  programs: Program[]
  functions: JsFunction[]
  defaultUsername: string
  /** Write-only from the renderer: set to change the default password, omit to keep it. */
  defaultPassword?: string
  /** Read-only for the renderer. */
  hasDefaultPassword?: boolean
  devices: DeviceConfig[]
  buttons: CustomButton[]
}

/** Live progress for a file-browser upload or download. */
export interface TransferProgress {
  bytesDone: number
  bytesTotal: number
  filesDone: number
  filesTotal: number
}

/** One item of a device folder, for the file browser. `link`: a symbolic link; `kind` is what it points to. */
export interface RemoteEntry {
  name: string
  kind: 'dir' | 'file' | 'other'
  link?: boolean
  size: number
  /** Seconds since 1970. */
  mtime: number
}

export interface RemoteListing {
  /** Absolute path of the folder. */
  path: string
  entries: RemoteEntry[]
}

export interface RemoteFileHead {
  /** The first bytes of the file (all of it unless `truncated`). */
  data: Uint8Array
  /** Full size in bytes. */
  size: number
  /** Seconds since 1970, to notice edits made elsewhere before saving. */
  mtime: number
  truncated: boolean
}

/**
 * Loaded file-viewer content carried when a file tab moves between windows, so the destination
 * doesn't re-fetch (and keeps unsaved edits). Image bytes travel as Uint8Array over IPC.
 */
export type FileTabSnapshot =
  | { kind: 'unknown' }
  | { kind: 'error'; message: string }
  | { kind: 'binary' }
  | {
      kind: 'text'
      text: string
      draft: string
      truncated: boolean
      mtime: number
      crlf: boolean
      bom: boolean
      readOnly?: string
    }
  | {
      kind: 'image'
      data: Uint8Array
      mime: string
      width?: number
      height?: number
    }

/** One file or empty folder from a Chrome upload. `path` is relative (`models/a.bin`, or `models/empty/` for a folder). */
export interface BrowserUpload {
  path: string
  file?: File
}

/** A file opened as its own window tab (popped out of the file viewer dialog). */
export interface FileTab {
  id: string
  deviceId: string
  path: string
  name: string
  size: number
  /** Present after the viewer has loaded (or when moved from another window). */
  snapshot?: FileTabSnapshot
  /** Bumped when the tab is moved so the viewer remounts with the new snapshot. */
  epoch?: number
}

/** Device-tab UI/shell state carried when the tab is dragged to another window. */
export interface DeviceTabPark {
  deviceId: string
  /** Tab id when it is not the same as `deviceId` (a duplicated tab). */
  tabId?: string
  /** Live SSH shell to adopt in the destination (not closed on the source). */
  shellSessionId?: string
  /** xterm scrollback + screen, painted before live output resumes. */
  terminalBuffer?: string
  /** File browser folder. */
  filesPath?: string
  /** Open file-viewer dialog on the device tab, including unsaved edits. */
  preview?: {
    path: string
    name: string
    size: number
    snapshot?: FileTabSnapshot
  }
}

/** Fake devices served by the app itself (developer mode), on 127.0.0.N. */
export interface MockStatus {
  running: boolean
  hosts: { host: string; port: number }[]
  /** The password they accept, while running. */
  password?: string
}

export interface VaultState {
  exists: boolean
  unlocked: boolean
}

/** From a TCP check of the SSH port; 'connecting' until the first check finishes. */
export type ConnState = 'connecting' | 'online' | 'offline'

export interface DeviceStatus {
  id: string
  state: ConnState
  /** Last SSH login problem (auth, host key), shown on the device screen. */
  error?: string
  lastSeen?: number
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  durationMs: number
  error?: string
}

export interface WebStatus {
  running: boolean
  port: number
  urls: string[]
  error?: string
}

export interface AppApi {
  vaultState(): Promise<VaultState>
  createVault(master: string): Promise<void>
  unlockVault(master: string): Promise<boolean>
  lockVault(): Promise<void>
  changeMaster(current: string, next: string): Promise<boolean>
  /** Checks the master password; when right, the next config save may turn expert mode on. */
  verifyMaster(master: string): Promise<boolean>
  resetVault(): Promise<void>
  getConfig(): Promise<AppConfig>
  saveConfig(config: AppConfig): Promise<AppConfig>
  /** Another window saved the config (or this one: the save return is enough). */
  onConfig(cb: (config: AppConfig) => void): () => void
  /** This or another window locked the vault. */
  onLocked(cb: () => void): () => void
  /** This or another window unlocked (or created) the vault. */
  onUnlocked(cb: () => void): () => void
  /** While dragging a device tab: what releasing now would do. */
  previewDeviceTabDrop(): Promise<'stay' | 'merge' | 'detach'>
  /**
   * End of a device-tab drag: `stay` if released over this window, `moved` if another window took it,
   * `detached` if a new window was opened for it (that window has no home tab).
   */
  dropDeviceTab(tabId: string, park?: DeviceTabPark): Promise<'stay' | 'moved' | 'detached'>
  /**
   * End of a file-tab drag: same outcomes as `dropDeviceTab`. The receiving window gets the full
   * `FileTab` (merge) or a new window is opened with that file tab (detach).
   */
  dropFileTab(file: FileTab): Promise<'stay' | 'moved' | 'detached'>
  /** Clears the merge highlight on other windows (cancel or end of drag). */
  endDeviceTabDrag(): Promise<void>
  /** Another window dropped a device tab onto this one (optional parked UI/shell state). */
  onAcceptDeviceTab(cb: (tabId: string, park?: DeviceTabPark) => void): () => void
  /** Another window dropped a file tab onto this one. */
  onAcceptFileTab(cb: (file: FileTab) => void): () => void
  /** True while another window is dragging a tab over this one (merge target). */
  onTabHighlight(cb: (on: boolean) => void): () => void
  /** Opens the file as a tab in a new window (no home tab). */
  popOutFile(file: Omit<FileTab, 'id'>): Promise<void>
  /** Consumes the file tabs staged for a window opened with `#fileSeed=` (includes snapshots). */
  takeFileSeed(token: string): Promise<FileTab[] | null>
  /** Main pushes file tabs after load when a window was opened with a file seed. */
  onSeedFiles(cb: (files: FileTab[], activeFile: string | null) => void): () => void
  /** Parked device-tab state for a window opened by dragging a device tab out. */
  takeDevicePark(tabId: string): Promise<DeviceTabPark | null>
  /** Main pushes parked device state after load (and on merge). */
  onDevicePark(cb: (park: DeviceTabPark) => void): () => void
  /**
   * Keep a shell open without a window: call before the source tab unmounts when moving.
   * Returns false if the session is gone.
   */
  /** Park a shell for a tab move. Pass `epoch` from the last adopt so a stale Strict Mode park is ignored. */
  parkShell(sessionId: string, epoch?: number): Promise<boolean>
  /** Adopt a parked shell; returns the new epoch (>0) or 0 if the session is gone. */
  adoptShell(sessionId: string, cols: number, rows: number): Promise<number>
  /** Whether a shell session is still alive (including parked). */
  hasShell(sessionId: string): Promise<boolean>
  /** End a shell that is still parked after a failed/aborted tab move remount. */
  closeParkedShell(sessionId: string): Promise<boolean>
  getStatuses(): Promise<DeviceStatus[]>
  onStatus(cb: (status: DeviceStatus) => void): () => void
  exec(deviceId: string, command: string, sudo?: boolean): Promise<ExecResult>
  getCheckResults(): Promise<DeviceChecks[]>
  onCheckResults(cb: (checks: DeviceChecks) => void): () => void
  /** Runs the program's checks now on one device, or on every device when omitted. */
  runChecks(deviceId?: string): Promise<void>
  /** Measures a core check's current value on a device without judging it, to capture the expected value. */
  probeCheck(deviceId: string, check: CoreCheck): Promise<ProbeResult>
  /** Runs one core check (saved or not) on a device, without recording it. */
  testCheck(deviceId: string, check: CoreCheck): Promise<CheckResult>
  forgetHostKey(deviceId: string): Promise<void>
  /** Lists a device folder over SFTP (`~` and `~/x` = login home). */
  listFiles(deviceId: string, dir: string): Promise<RemoteListing>
  /** Asks for a folder on this PC and copies the device files or folders into it; null if cancelled. */
  downloadFiles(
    deviceId: string,
    remotePaths: string[],
    onProgress?: (p: TransferProgress) => void
  ): Promise<{ dir: string; files: number; bytes: number } | null>
  /** Copies device files or folders to a temporary folder and starts dragging them (drop into Explorer). */
  dragFiles(deviceId: string, remotePaths: string[], onProgress?: (p: TransferProgress) => void): Promise<void>
  renameFile(deviceId: string, from: string, to: string): Promise<void>
  /** Deletes device files or folders (folders recursively). */
  removeFiles(deviceId: string, remotePaths: string[]): Promise<void>
  /** Reads up to `maxBytes` of a device file, for previews; `onProgress` gets the bytes read so far. */
  readRemoteFile(
    deviceId: string,
    path: string,
    maxBytes: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<RemoteFileHead>
  /**
   * Replaces a device file's content, keeping its permissions. With `expectMtime` it fails (message contains
   * "changed on the device") if the file was modified since it was read.
   */
  writeRemoteFile(deviceId: string, path: string, data: Uint8Array, expectMtime?: number): Promise<{ size: number; mtime: number }>
  /** Copies files or folders from this PC into a device folder; asks for files when `localPaths` is omitted. */
  uploadFiles(
    deviceId: string,
    remoteDir: string,
    localPaths?: string[],
    onProgress?: (p: TransferProgress) => void
  ): Promise<{ files: number; bytes: number } | null>
  /** Chrome: upload files or folders chosen in the page (no local path on the Corral PC). */
  uploadBrowserFiles(
    deviceId: string,
    remoteDir: string,
    files: BrowserUpload[],
    onProgress?: (p: TransferProgress) => void
  ): Promise<{ files: number; bytes: number }>
  /** The path on this PC of a file dropped into the window. */
  pathForFile(file: File): string
  /** Opens a folder of this PC in Explorer. */
  openLocalPath(path: string): Promise<void>
  openShell(deviceId: string, cols: number, rows: number): Promise<string>
  writeShell(sessionId: string, data: string): void
  resizeShell(sessionId: string, cols: number, rows: number): void
  closeShell(sessionId: string): Promise<boolean>
  onShellData(cb: (sessionId: string, data: string) => void): () => void
  onShellExit(cb: (sessionId: string, reason: string) => void): () => void
  /** Rejects if an action is already running on that device. */
  runAction(deviceId: string, actionId: string, params?: Record<string, string>): Promise<void>
  /**
   * Runs an unsaved action as it is in its dialog; returns the run id. Updates arrive through `onActionRun` with
   * `test` set. Rejects if an action is already running on that device.
   */
  testAction(deviceId: string, action: Action, params?: Record<string, string>): Promise<string>
  /** Stops after the current step. */
  stopAction(runId: string): Promise<void>
  /** The latest run on each device. */
  getActionRuns(): Promise<ActionRun[]>
  onActionRun(cb: (run: ActionRun) => void): () => void
  /** Runs a function (saved or not) once on a device; `strict` judges it as a custom check (true or false only). */
  testFunction(deviceId: string, fn: JsFunction, args: Record<string, string>, strict?: boolean): Promise<FunctionTestResult>
  getHistory(kind: UsageKind, id: string): Promise<UsageHistory>
  getCampaigns(): Promise<Campaign[]>
  /** Saves names, rows and columns; the stored cell results are kept (except for removed rows and columns). */
  saveCampaigns(campaigns: Campaign[]): Promise<Campaign[]>
  /**
   * Queues cells of a campaign table (each device runs its cells one at a time, devices in parallel). Within one
   * call, a failed cell skips the device's later cells.
   */
  runCampaign(target: CampaignCells): Promise<void>
  /** Runs a failed check cell's fix action, then the check again. */
  fixCampaignCell(target: CampaignCells, params?: Record<string, string>): Promise<void>
  /** Drops queued cells and stops running actions of a table. */
  stopCampaign(campaignId: string, tableId: string): Promise<void>
  /** Clears results of a table; with cells, only those. */
  clearCampaign(campaignId: string, tableId: string, cells?: { deviceId: string; columnId: string }[]): Promise<void>
  onCampaign(cb: (campaign: Campaign) => void): () => void
  /** Another window saved the campaign list (full replace). */
  onCampaignsSaved(cb: (campaigns: Campaign[]) => void): () => void
  mockStatus(): Promise<MockStatus>
  /** Rejects if an address is taken; nothing is left running then. */
  startMocks(count: number, port: number, password: string): Promise<MockStatus>
  stopMocks(): Promise<MockStatus>
  /** Called with the check or action whose history changed. */
  onHistory(cb: (kind: UsageKind, id: string) => void): () => void
  openConfigFolder(): Promise<void>
  pickKeyFile(): Promise<string | null>
  pickLocalPath(mode: 'file' | 'folder'): Promise<string | null>
  /** Save programs, checks and actions as a catalog JSON file. Returns the path, or null if cancelled. */
  exportCatalog(): Promise<string | null>
  /** Open a catalog JSON file. Returns its text and file name, or null if cancelled. */
  readCatalogFile(): Promise<{ name: string; text: string } | null>
  /** Where checks and programs are stored (next to the executable). */
  checksFilePath(): Promise<string>
  showChecksFile(): Promise<void>
  /** Whether the Settings web server is listening, and the URLs to open. */
  webStatus(): Promise<WebStatus>
}
