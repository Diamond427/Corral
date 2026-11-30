/** default: the shared default password; custom: this device's own password; key: SSH private key file. */
export type AuthMethod = 'default' | 'custom' | 'key'

export interface DeviceConfig {
  id: string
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

export type CoreType = 'checksum' | 'fileCount'
/** cksum: POSIX CRC32 plus byte count, built into Ubuntu and the cheapest to compute. */
export type HashAlgorithm = 'cksum' | 'md5' | 'sha256'
export type CountOperator = 'eq' | 'gte' | 'lte'

/** Something actually measured on the device. Lives inside exactly one check. */
export interface CoreCheck {
  kind: 'core'
  id: string
  /** Optional; the UI falls back to the type and path. */
  name: string
  type: CoreType
  /** checksum: a file, or a directory (hash over all files inside). fileCount: a directory. */
  path: string
  /** Run as root with the device's stored password, for files the login user can't read. */
  sudo?: boolean
  algorithm?: HashAlgorithm
  expectedHash?: string
  /** fileCount: shell glob such as *.onnx; empty means every file. */
  pattern?: string
  recursive?: boolean
  operator?: CountOperator
  expectedCount?: number
}

/** Includes another check, by id, so it can be shared between checks. */
export interface CheckRef {
  kind: 'ref'
  id: string
  checkId: string
}

export type CheckPart = CoreCheck | CheckRef

/** A named check made of core checks and other checks. Passes when everything inside passes. */
export interface Check {
  id: string
  name: string
  items: CheckPart[]
}

/** What is installed on a device; running checks on the device runs its program's checks. */
export interface Program {
  id: string
  name: string
  description?: string
  checkIds: string[]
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
  checks: Check[]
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

export type ConnState = 'connecting' | 'online' | 'offline' | 'error'

export interface DeviceStatus {
  id: string
  state: ConnState
  error?: string
  lastSeen?: number
  hostname?: string
  model?: string
  l4t?: string
  uptimeSec?: number
  load1?: number
  cpuPercent?: number
  gpuPercent?: number
  memUsedMB?: number
  memTotalMB?: number
  diskUsedPercent?: number
  temps?: Record<string, number>
  maxTempC?: number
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
  reconnect(deviceId: string): Promise<void>
  forgetHostKey(deviceId: string): Promise<void>
  openShell(deviceId: string, cols: number, rows: number): Promise<string>
  writeShell(sessionId: string, data: string): void
  resizeShell(sessionId: string, cols: number, rows: number): void
  closeShell(sessionId: string): void
  onShellData(cb: (sessionId: string, data: string) => void): () => void
  onShellExit(cb: (sessionId: string, reason: string) => void): () => void
  openConfigFolder(): Promise<void>
  pickKeyFile(): Promise<string | null>
  /** Shows a save dialog and writes the text. Returns false if cancelled. */
  saveJsonFile(defaultName: string, content: string): Promise<boolean>
  /** Shows an open dialog and returns the file's text, or null if cancelled. */
  openJsonFile(): Promise<string | null>
}
