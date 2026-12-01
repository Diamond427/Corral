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

export type CoreType = 'checksum' | 'fileCount' | 'fileSize'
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

export type ActionStep = CoreAction | CheckStep | ActionCall

/** Steps run in order; the first one that fails stops the rest. */
export interface Action {
  id: string
  name: string
  /** Ask before running. */
  confirm?: boolean
  steps: ActionStep[]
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
  type: CoreActionType | 'check'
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
  steps: StepRun[]
  /** Set while a stop is waiting for the current step. */
  stopping?: boolean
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

export interface ProbeResult {
  actual?: string
  error?: string
}

export interface AppConfig {
  pollIntervalMs: number
  /** Show instructions, examples and long placeholders. */
  verbose: boolean
  checks: Check[]
  actions: Action[]
  programs: Program[]
  defaultUsername: string
  /** Write-only from the renderer: set to change the default password, omit to keep it. */
  defaultPassword?: string
  /** Read-only for the renderer. */
  hasDefaultPassword?: boolean
  devices: DeviceConfig[]
  buttons: CustomButton[]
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

export interface JetsonApi {
  vaultState(): Promise<VaultState>
  createVault(master: string): Promise<void>
  unlockVault(master: string): Promise<boolean>
  lockVault(): Promise<void>
  changeMaster(current: string, next: string): Promise<boolean>
  resetVault(): Promise<void>
  getConfig(): Promise<AppConfig>
  saveConfig(config: AppConfig): Promise<AppConfig>
  getStatuses(): Promise<DeviceStatus[]>
  onStatus(cb: (status: DeviceStatus) => void): () => void
  exec(deviceId: string, command: string, sudo?: boolean): Promise<ExecResult>
  getCheckResults(): Promise<DeviceChecks[]>
  onCheckResults(cb: (checks: DeviceChecks) => void): () => void
  /** Runs the program's checks now on one device, or on every device when omitted. */
  runChecks(deviceId?: string): Promise<void>
  /** Measures a core check's current value on a device without judging it, to capture the expected value. */
  probeCheck(deviceId: string, check: CoreCheck): Promise<ProbeResult>
  forgetHostKey(deviceId: string): Promise<void>
  openShell(deviceId: string, cols: number, rows: number): Promise<string>
  writeShell(sessionId: string, data: string): void
  resizeShell(sessionId: string, cols: number, rows: number): void
  closeShell(sessionId: string): void
  onShellData(cb: (sessionId: string, data: string) => void): () => void
  onShellExit(cb: (sessionId: string, reason: string) => void): () => void
  /** Rejects if an action is already running on that device. */
  runAction(deviceId: string, actionId: string): Promise<void>
  /** Stops after the current step. */
  stopAction(runId: string): Promise<void>
  /** The latest run on each device. */
  getActionRuns(): Promise<ActionRun[]>
  onActionRun(cb: (run: ActionRun) => void): () => void
  openConfigFolder(): Promise<void>
  pickKeyFile(): Promise<string | null>
  pickLocalPath(mode: 'file' | 'folder'): Promise<string | null>
  /** Where checks and programs are stored (next to the executable). */
  checksFilePath(): Promise<string>
  showChecksFile(): Promise<void>
}
