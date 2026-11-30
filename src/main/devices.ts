import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2'
import type { AppConfig, DeviceConfig, DeviceStatus, ExecResult } from '../shared/types'
import { getDevicePassword } from './config'
import { forgetHostKey, verifyHostKey } from './knownHosts'
import { shellQuote } from './shell'
import { parseStatus, STATUS_SCRIPT, type CpuSample } from './status'

const MAX_OUTPUT = 1_000_000
const MIN_BACKOFF = 2000
const MAX_BACKOFF = 30000

export interface ShellSink {
  onData(data: string): void
  onExit(reason: string): void
}

interface ShellSession {
  deviceId: string
  stream: ClientChannel
  sink: ShellSink
  closed: boolean
}

class DeviceConnection {
  status: DeviceStatus
  private client: Client | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private backoff = MIN_BACKOFF
  private polling = false
  private stopped = false
  private hostKeyRejected = false
  /** Auth or host-key failures: retrying won't help and may trip fail2ban. */
  private fatal = false
  private prevCpu: CpuSample | undefined

  constructor(
    readonly cfg: DeviceConfig,
    readonly pollIntervalMs: number,
    private emit: (s: DeviceStatus) => void,
    private onDisconnect: () => void
  ) {
    this.status = { id: cfg.id, state: 'offline' }
  }

  get hostPort(): string {
    return `${this.cfg.host}:${this.cfg.port}`
  }

  private get readyClient(): Client | null {
    return this.status.state === 'online' ? this.client : null
  }

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    this.clearTimers()
    this.client?.end()
    this.client = null
  }

  reconnect(): void {
    this.stop()
    this.backoff = MIN_BACKOFF
    this.start()
  }

  private clearTimers(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.pollTimer = null
    this.reconnectTimer = null
  }

  private update(patch: Partial<DeviceStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit(this.status)
  }

  private connect(): void {
    const options: ConnectConfig = {
      host: this.cfg.host,
      port: this.cfg.port || 22,
      username: this.cfg.username,
      readyTimeout: 8000,
      keepaliveInterval: 5000,
      keepaliveCountMax: 3,
      hostHash: 'sha256',
      hostVerifier: (hash: string) => {
        const ok = verifyHostKey(this.hostPort, hash)
        if (!ok) this.hostKeyRejected = true
        return ok
      }
    }

    let password: string | undefined
    try {
      if (!this.cfg.username) throw new Error('No username (set a default username in Settings)')
      if (this.cfg.auth === 'key') {
        if (!this.cfg.privateKeyPath) throw new Error('No private key file configured')
        options.privateKey = fs.readFileSync(this.cfg.privateKeyPath)
      } else {
        password = getDevicePassword(this.cfg)
        if (!password) {
          throw new Error(this.cfg.auth === 'default' ? 'No default password set in Settings' : 'No password stored')
        }
        options.password = password
        options.tryKeyboard = true
      }
    } catch (err) {
      this.update({ state: 'error', error: (err as Error).message })
      return
    }

    this.hostKeyRejected = false
    this.fatal = false
    this.update({ state: 'connecting', error: undefined })
    const client = new Client()
    this.client = client

    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => password ?? ''))
    })

    client.on('ready', () => {
      this.backoff = MIN_BACKOFF
      this.prevCpu = undefined
      this.update({ state: 'online', error: undefined })
      void this.poll()
      this.pollTimer = setInterval(() => void this.poll(), this.pollIntervalMs)
    })

    client.on('error', (err: Error & { level?: string }) => {
      if (this.hostKeyRejected) {
        this.fatal = true
        this.status = { ...this.status, error: 'Host key changed. If this Jetson was reflashed, use "Forget host key".' }
      } else {
        this.fatal = err.level === 'client-authentication'
        this.status = { ...this.status, error: this.fatal ? 'Authentication failed' : err.message }
      }
    })

    client.on('close', () => {
      if (this.client !== client) return
      this.client = null
      this.clearTimers()
      this.onDisconnect()
      this.update({ state: this.fatal ? 'error' : 'offline' })
      if (!this.stopped && !this.fatal) {
        this.reconnectTimer = setTimeout(() => this.connect(), this.backoff)
        this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF)
      }
    })

    client.connect(options)
  }

  private async poll(): Promise<void> {
    if (this.polling || !this.readyClient) return
    this.polling = true
    try {
      const res = await this.exec(STATUS_SCRIPT, 10000)
      if (res.code === 0 || res.stdout) {
        const { status, cpu } = parseStatus(res.stdout, this.prevCpu)
        this.prevCpu = cpu
        this.update({ ...status, lastSeen: Date.now() })
      }
    } finally {
      this.polling = false
    }
  }

  /** With `sudo`, runs the command as root and answers sudo's prompt with the stored password. */
  execAsRoot(command: string, timeoutMs = 60000): Promise<ExecResult> {
    const password = getDevicePassword(this.cfg)
    if (!password) {
      return Promise.resolve({ code: null, stdout: '', stderr: '', durationMs: 0, error: 'No password stored for sudo' })
    }
    return this.exec(`sudo -S -k -p '' sh -c ${shellQuote(command)}`, timeoutMs, password + '\n')
  }

  exec(command: string, timeoutMs = 60000, stdin?: string): Promise<ExecResult> {
    const started = Date.now()
    const client = this.readyClient
    if (!client) {
      return Promise.resolve({ code: null, stdout: '', stderr: '', durationMs: 0, error: 'Device is not connected' })
    }
    return new Promise((resolve) => {
      client.exec(command, (err, stream) => {
        if (err) {
          resolve({ code: null, stdout: '', stderr: '', durationMs: Date.now() - started, error: err.message })
          return
        }
        let stdout = ''
        let stderr = ''
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          stream.close()
        }, timeoutMs)
        stream.on('data', (d: Buffer) => {
          if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf-8')
        })
        stream.stderr.on('data', (d: Buffer) => {
          if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf-8')
        })
        if (stdin !== undefined) stream.write(stdin)
        stream.on('close', (code: number | null) => {
          clearTimeout(timer)
          resolve({
            code: timedOut ? null : (code ?? null),
            stdout,
            stderr,
            durationMs: Date.now() - started,
            error: timedOut ? `Timed out after ${Math.round(timeoutMs / 1000)}s` : undefined
          })
        })
      })
    })
  }

  openShell(cols: number, rows: number): Promise<ClientChannel> {
    const client = this.readyClient
    if (!client) return Promise.reject(new Error('Device is not connected'))
    return new Promise((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => (err ? reject(err) : resolve(stream)))
    })
  }
}

export class DeviceManager {
  private devices = new Map<string, DeviceConnection>()
  private shells = new Map<string, ShellSession>()

  constructor(private emit: (s: DeviceStatus) => void) {}

  /** Starts, stops or restarts connections to match the config. `forceRestart` covers credential changes. */
  apply(config: AppConfig, forceRestart: ReadonlySet<string> = new Set()): void {
    const devices = config.devices.map((d) => ({ ...d, username: d.username || config.defaultUsername }))
    const next = new Map(devices.map((d) => [d.id, d]))
    for (const [id, conn] of this.devices) {
      const cfg = next.get(id)
      const changed =
        !cfg || connectionKey(cfg, config.pollIntervalMs) !== connectionKey(conn.cfg, conn.pollIntervalMs)
      if (changed || forceRestart.has(id)) {
        conn.stop()
        this.devices.delete(id)
      }
    }
    for (const cfg of devices) {
      if (this.devices.has(cfg.id)) continue
      const conn = new DeviceConnection(cfg, config.pollIntervalMs, this.emit, () => this.closeDeviceShells(cfg.id))
      this.devices.set(cfg.id, conn)
      conn.start()
    }
  }

  statuses(): DeviceStatus[] {
    return [...this.devices.values()].map((d) => d.status)
  }

  exec(deviceId: string, command: string, sudo = false, timeoutMs = 60000): Promise<ExecResult> {
    const conn = this.devices.get(deviceId)
    if (!conn) return Promise.resolve({ code: null, stdout: '', stderr: '', durationMs: 0, error: 'Unknown device' })
    return sudo ? conn.execAsRoot(command, timeoutMs) : conn.exec(command, timeoutMs)
  }

  reconnect(deviceId: string): void {
    this.devices.get(deviceId)?.reconnect()
  }

  forgetHostKey(deviceId: string): void {
    const conn = this.devices.get(deviceId)
    if (!conn) return
    forgetHostKey(conn.hostPort)
    conn.reconnect()
  }

  async openShell(deviceId: string, cols: number, rows: number, sink: ShellSink): Promise<string> {
    const conn = this.devices.get(deviceId)
    if (!conn) throw new Error('Unknown device')
    const stream = await conn.openShell(cols, rows)
    const id = randomUUID()
    const session: ShellSession = { deviceId, stream, sink, closed: false }
    this.shells.set(id, session)
    const decoder = new TextDecoder('utf-8')
    const forward = (d: Buffer): void => sink.onData(decoder.decode(d, { stream: true }))
    stream.on('data', forward)
    stream.stderr.on('data', forward)
    stream.on('close', () => this.finishShell(id, 'Session closed'))
    return id
  }

  writeShell(sessionId: string, data: string): void {
    this.shells.get(sessionId)?.stream.write(data)
  }

  resizeShell(sessionId: string, cols: number, rows: number): void {
    this.shells.get(sessionId)?.stream.setWindow(rows, cols, 0, 0)
  }

  closeShell(sessionId: string): void {
    const s = this.shells.get(sessionId)
    if (!s) return
    s.closed = true
    this.shells.delete(sessionId)
    s.stream.close()
  }

  closeShellsWhere(pred: (sink: ShellSink) => boolean): void {
    for (const [id, s] of this.shells) if (pred(s.sink)) this.closeShell(id)
  }

  stopAll(): void {
    for (const id of [...this.shells.keys()]) this.closeShell(id)
    for (const conn of this.devices.values()) conn.stop()
    this.devices.clear()
  }

  private closeDeviceShells(deviceId: string): void {
    for (const [id, s] of this.shells) if (s.deviceId === deviceId) this.finishShell(id, 'Connection lost')
  }

  private finishShell(id: string, reason: string): void {
    const s = this.shells.get(id)
    if (!s || s.closed) return
    s.closed = true
    this.shells.delete(id)
    s.sink.onExit(reason)
  }
}

function connectionKey(cfg: DeviceConfig, pollIntervalMs: number): string {
  return JSON.stringify([cfg.host, cfg.port, cfg.username, cfg.auth, cfg.privateKeyPath, pollIntervalMs])
}