import fs from 'node:fs'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { Client, type Algorithms, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { AppConfig, DeviceConfig, DeviceStatus, ExecResult } from '../shared/types'
import { getDevicePassword } from './config'
import { forgetHostKey, verifyHostKey } from './knownHosts'
import { shellQuote } from './shell'

const MAX_OUTPUT = 1_000_000
const PORT_TIMEOUT_MS = 2000
/** An SSH session nobody is using is closed after this long. */
const IDLE_CLOSE_MS = 60_000

/**
 * Prefer modern AEAD / CTR ciphers (usually the quickest on PCs with AES-NI). Still encrypted; listed first so
 * negotiation picks them when the device supports them. ChaCha20 is omitted: ssh2 only accepts it when its
 * optional crypto binding is present, and listing it otherwise throws.
 */
const FAST_SSH_CIPHERS: NonNullable<Algorithms['cipher']> = [
  'aes128-gcm@openssh.com',
  'aes256-gcm@openssh.com',
  'aes128-ctr',
  'aes192-ctr',
  'aes256-ctr'
]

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

const failed = (error: string, started = Date.now()): ExecResult => ({
  code: null,
  stdout: '',
  stderr: '',
  durationMs: Date.now() - started,
  error
})

/** Reachability only: a TCP connect to the SSH port, closed at once. No login is attempted. */
function portOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (ok: boolean): void => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(PORT_TIMEOUT_MS, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

class DeviceConnection {
  status: DeviceStatus
  private client: Client | null = null
  private connecting: Promise<Client> | null = null
  /** Reused across list/upload/download so each folder open doesn't open a new SFTP channel. */
  private sftp: SFTPWrapper | null = null
  private sftpOpening: Promise<SFTPWrapper> | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private probing = false
  private stopped = false
  /** Open shells plus running commands; the session closes when this drops to zero for a while. */
  private users = 0

  constructor(
    readonly cfg: DeviceConfig,
    readonly pollIntervalMs: number,
    readonly fastSshCiphers: boolean,
    private emit: (s: DeviceStatus) => void,
    private onDisconnect: () => void
  ) {
    this.status = { id: cfg.id, state: 'connecting' }
  }

  get hostPort(): string {
    return `${this.cfg.host}:${this.cfg.port}`
  }

  start(): void {
    this.stopped = false
    void this.probe()
    this.pollTimer = setInterval(() => void this.probe(), this.pollIntervalMs)
  }

  stop(): void {
    this.stopped = true
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    this.closeSession()
  }

  /** Drops the SSH session (the next use logs in again) and re-checks the port now. */
  reconnect(): void {
    this.closeSession()
    this.update({ error: undefined })
    void this.probe()
  }

  private update(patch: Partial<DeviceStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit(this.status)
  }

  private async probe(): Promise<void> {
    if (this.probing) return
    this.probing = true
    try {
      const open = await portOpen(this.cfg.host, this.cfg.port || 22)
      if (this.stopped) return
      const state = open ? 'online' : 'offline'
      if (state !== this.status.state) this.update({ state, lastSeen: open ? Date.now() : this.status.lastSeen })
      else if (open) this.status = { ...this.status, lastSeen: Date.now() }
    } finally {
      this.probing = false
    }
  }

  private closeSession(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const sftp = this.sftp
    this.sftp = null
    this.sftpOpening = null
    try {
      sftp?.end()
    } catch {
      /* already closed */
    }
    const client = this.client
    this.client = null
    this.connecting = null
    client?.end()
  }

  /** Opens one SFTP channel and keeps it for later file-browser / transfer calls. */
  private getSftp(): Promise<SFTPWrapper> {
    if (this.sftp) return Promise.resolve(this.sftp)
    if (this.sftpOpening) return this.sftpOpening
    this.sftpOpening = (async () => {
      try {
        const client = await this.session()
        const sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
          client.sftp((err, s) => (err ? reject(err) : resolve(s)))
        )
        if (this.stopped || !this.client) {
          try {
            sftp.end()
          } catch {
            /* ignore */
          }
          throw new Error('Device disconnected')
        }
        sftp.on('close', () => {
          if (this.sftp === sftp) this.sftp = null
        })
        this.sftp = sftp
        return sftp
      } finally {
        this.sftpOpening = null
      }
    })()
    return this.sftpOpening
  }

  private acquire(): void {
    this.users++
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private release(): void {
    this.users = Math.max(0, this.users - 1)
    if (this.users > 0 || !this.client) return
    this.idleTimer = setTimeout(() => this.closeSession(), IDLE_CLOSE_MS)
  }

  /** Logs in on first use and reuses the session while it is open. */
  private session(): Promise<Client> {
    if (this.client) return Promise.resolve(this.client)
    if (this.connecting) return this.connecting

    let password: string | undefined
    const options: ConnectConfig = {
      host: this.cfg.host,
      port: this.cfg.port || 22,
      username: this.cfg.username,
      readyTimeout: 8000,
      keepaliveInterval: 5000,
      keepaliveCountMax: 3,
      hostHash: 'sha256',
      ...(this.fastSshCiphers ? { algorithms: { cipher: FAST_SSH_CIPHERS } } : {})
    }
    try {
      if (!this.cfg.username) throw new Error('No username (set a default username in Settings)')
      if (this.cfg.auth === 'key') {
        if (!this.cfg.privateKeyPath) throw new Error('No private key file configured')
        options.privateKey = fs.readFileSync(this.cfg.privateKeyPath)
      } else {
        password = getDevicePassword(this.cfg)
        if (!password) throw new Error(this.cfg.auth === 'default' ? 'No default password set in Settings' : 'No password stored')
        options.password = password
        options.tryKeyboard = true
      }
    } catch (err) {
      this.update({ error: (err as Error).message })
      return Promise.reject(err)
    }

    let hostKeyRejected = false
    options.hostVerifier = (hash: string) => {
      const ok = verifyHostKey(this.hostPort, hash)
      if (!ok) hostKeyRejected = true
      return ok
    }

    const client = new Client()
    const attempt = new Promise<Client>((resolve, reject) => {
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => password ?? ''))
      })
      client.once('ready', () => {
        if (this.connecting !== attempt) {
          client.end()
          return reject(new Error('Connection was closed'))
        }
        this.client = client
        this.connecting = null
        this.update({ error: undefined })
        resolve(client)
      })
      client.on('error', (err: Error & { level?: string }) => {
        const message = hostKeyRejected
          ? 'Host key changed. If this device was reinstalled or reflashed, use "Forget host key".'
          : err.level === 'client-authentication'
            ? 'Authentication failed'
            : err.message
        if (this.connecting === attempt) {
          this.connecting = null
          this.update({ error: message })
        }
        reject(new Error(message))
      })
      client.on('close', () => {
        if (this.connecting === attempt) this.connecting = null
        if (this.client !== client) return
        this.client = null
        this.onDisconnect()
      })
    })
    this.connecting = attempt
    client.connect(options)
    return attempt
  }

  /** With `sudo`, runs the command as root and answers sudo's prompt with the stored password. */
  execAsRoot(command: string, timeoutMs = 60000): Promise<ExecResult> {
    const password = getDevicePassword(this.cfg)
    if (!password) return Promise.resolve(failed('No password stored for sudo'))
    return this.exec(`sudo -S -k -p '' env JM_HOME="$HOME" sh -c ${shellQuote(command)}`, timeoutMs, password + '\n')
  }

  async exec(command: string, timeoutMs = 60000, stdin?: string): Promise<ExecResult> {
    const started = Date.now()
    if (this.status.state !== 'online') return failed('Device is not reachable')
    this.acquire()
    try {
      const client = await this.session()
      return await new Promise<ExecResult>((resolve) => {
        client.exec(command, (err, stream) => {
          if (err) return resolve(failed(err.message, started))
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
    } catch (err) {
      return failed((err as Error).message, started)
    } finally {
      this.release()
    }
  }

  /** Runs `fn` on a reused SFTP channel (opened on first use, closed with the SSH session). */
  async withSftp<T>(fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    if (this.status.state !== 'online') throw new Error('Device is not reachable')
    this.acquire()
    try {
      const sftp = await this.getSftp()
      return await fn(sftp)
    } finally {
      this.release()
    }
  }

  async openShell(cols: number, rows: number): Promise<ClientChannel> {
    if (this.status.state !== 'online') throw new Error('Device is not reachable')
    this.acquire()
    try {
      const client = await this.session()
      const stream = await new Promise<ClientChannel>((resolve, reject) =>
        client.shell({ term: 'xterm-256color', cols, rows }, (err, s) => (err ? reject(err) : resolve(s)))
      )
      stream.once('close', () => this.release())
      return stream
    } catch (err) {
      this.release()
      throw err
    }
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
    const fast = config.fastSshCiphers !== false
    for (const [id, conn] of this.devices) {
      const cfg = next.get(id)
      const changed =
        !cfg ||
        connectionKey(cfg, config.pollIntervalMs, fast) !==
          connectionKey(conn.cfg, conn.pollIntervalMs, conn.fastSshCiphers)
      if (changed || forceRestart.has(id)) {
        conn.stop()
        this.devices.delete(id)
      }
    }
    for (const cfg of devices) {
      if (this.devices.has(cfg.id)) continue
      const conn = new DeviceConnection(cfg, config.pollIntervalMs, fast, this.emit, () => this.closeDeviceShells(cfg.id))
      this.devices.set(cfg.id, conn)
      conn.start()
    }
  }

  statuses(): DeviceStatus[] {
    return [...this.devices.values()].map((d) => d.status)
  }

  exec(deviceId: string, command: string, sudo = false, timeoutMs = 60000): Promise<ExecResult> {
    const conn = this.devices.get(deviceId)
    if (!conn) return Promise.resolve(failed('Unknown device'))
    return sudo ? conn.execAsRoot(command, timeoutMs) : conn.exec(command, timeoutMs)
  }

  withSftp<T>(deviceId: string, fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const conn = this.devices.get(deviceId)
    if (!conn) return Promise.reject(new Error('Unknown device'))
    return conn.withSftp(fn)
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

function connectionKey(cfg: DeviceConfig, pollIntervalMs: number, fastSshCiphers: boolean): string {
  return JSON.stringify([cfg.host, cfg.port, cfg.username, cfg.auth, cfg.privateKeyPath, pollIntervalMs, fastSshCiphers])
}
