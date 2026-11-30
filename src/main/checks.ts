import { deviceCores, type CheckSource } from '../shared/checkTree'
import type {
  AppConfig,
  CheckResult,
  CoreCheck,
  ConnState,
  DeviceChecks,
  DeviceConfig,
  DeviceStatus,
  ExecResult,
  ProbeResult
} from '../shared/types'
import { shellQuote } from './shell'

const MISSING = '@@MISSING'
const CHECK_TIMEOUT_MS = 120_000

type Exec = (deviceId: string, command: string, sudo: boolean, timeoutMs: number) => Promise<ExecResult>

/** `~/x` is expanded against the login user's home; with sudo that is root's home on Ubuntu. */
function quotePath(p: string): string {
  const path = p.trim()
  if (path === '~') return '"$HOME"'
  if (path.startsWith('~/')) return `"$HOME"/${shellQuote(path.slice(2))}`
  return shellQuote(path)
}

const HASH_TOOLS = {
  // cksum prints "CRC BYTES NAME"; keeping the byte count also catches size changes.
  cksum: { tool: 'cksum', fields: '1,2' },
  md5: { tool: 'md5sum', fields: '1' },
  sha256: { tool: 'sha256sum', fields: '1' }
} as const

export function buildCommand(check: CoreCheck): string {
  if (check.type === 'checksum') {
    const { tool, fields } = HASH_TOOLS[check.algorithm ?? 'cksum']
    return [
      `p=${quotePath(check.path)}`,
      `if [ -f "$p" ]; then ${tool} -- "$p" | cut -d' ' -f${fields}`,
      `elif [ -d "$p" ]; then cd "$p" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r ${tool} -- | ${tool} | cut -d' ' -f${fields}`,
      `else echo ${MISSING}; fi`
    ].join('; ')
  }
  const depth = check.recursive ? '' : ' -maxdepth 1'
  const name = check.pattern?.trim() ? ` -name ${shellQuote(check.pattern.trim())}` : ''
  return [
    `d=${quotePath(check.path)}`,
    `if [ -d "$d" ]; then find "$d" -mindepth 1${depth} -type f${name} -printf . | wc -c`,
    `else echo ${MISSING}; fi`
  ].join('; ')
}

function measure(res: ExecResult): { actual?: string; missing?: boolean; error?: string } {
  if (res.error) return { error: res.error }
  const value = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? ''
  if (value === MISSING) return { missing: true }
  if (res.code !== 0 || !value) return { error: res.stderr.trim() || `Exited with code ${res.code}` }
  return { actual: value }
}

function judge(check: CoreCheck, res: ExecResult): CheckResult {
  const at = Date.now()
  const m = measure(res)
  if (m.error) return { checkId: check.id, state: 'error', message: m.error, at }
  if (m.missing) {
    const what = check.type === 'fileCount' ? 'Directory' : 'Path'
    return { checkId: check.id, state: 'fail', message: `${what} not found`, at }
  }
  const actual = m.actual!

  if (check.type === 'checksum') {
    const expected = check.expectedHash?.trim().toLowerCase()
    if (!expected) return { checkId: check.id, state: 'error', actual, message: 'No expected checksum set', at }
    const ok = actual.toLowerCase() === expected
    return { checkId: check.id, state: ok ? 'pass' : 'fail', actual, message: ok ? undefined : 'Checksum mismatch', at }
  }

  const count = Number(actual)
  const expected = check.expectedCount
  if (!Number.isFinite(count)) return { checkId: check.id, state: 'error', actual, message: 'Unexpected output', at }
  if (expected === undefined) return { checkId: check.id, state: 'error', actual, message: 'No expected count set', at }
  const op = check.operator ?? 'eq'
  const ok = op === 'eq' ? count === expected : op === 'gte' ? count >= expected : count <= expected
  const sign = op === 'eq' ? '=' : op === 'gte' ? '≥' : '≤'
  return {
    checkId: check.id,
    state: ok ? 'pass' : 'fail',
    actual,
    message: ok ? undefined : `${count} files, expected ${sign} ${expected}`,
    at
  }
}

/** Runs checks only on request; nothing is scheduled. */
export class CheckRunner {
  private source: CheckSource = { checks: [], programs: [] }
  private devices: DeviceConfig[] = []
  private results = new Map<string, DeviceChecks>()
  private running = new Set<string>()
  private states = new Map<string, ConnState>()

  constructor(
    private exec: Exec,
    private emit: (checks: DeviceChecks) => void
  ) {}

  /** Drops results for removed devices and checks that no longer apply; does not run anything. */
  configure(config: AppConfig): void {
    this.source = { checks: config.checks, programs: config.programs }
    this.devices = config.devices
    const ids = new Set(config.devices.map((d) => d.id))
    for (const id of this.results.keys()) if (!ids.has(id)) this.results.delete(id)
    for (const d of this.devices) if (this.results.has(d.id)) this.publishIdle(d)
  }

  stop(): void {
    this.results.clear()
    this.states.clear()
  }

  all(): DeviceChecks[] {
    return [...this.results.values()]
  }

  onStatus(status: DeviceStatus): void {
    this.states.set(status.id, status.state)
  }

  async runAll(): Promise<void> {
    await Promise.all(this.devices.map((d) => this.runDevice(d.id)))
  }

  async runDevice(deviceId: string): Promise<void> {
    const device = this.devices.find((d) => d.id === deviceId)
    if (!device || this.running.has(deviceId)) return
    const checks = deviceCores(this.source, device)
    if (this.states.get(deviceId) !== 'online') {
      const at = Date.now()
      this.publish(
        deviceId,
        checks.map((c) => ({ checkId: c.id, state: 'error', message: 'Device not connected', at })),
        at
      )
      return
    }
    this.running.add(deviceId)
    try {
      const previous = new Map((this.results.get(deviceId)?.results ?? []).map((r) => [r.checkId, r]))
      let results: CheckResult[] = checks.map((c) => ({
        ...(previous.get(c.id) ?? { checkId: c.id, at: Date.now() }),
        state: 'running'
      }))
      this.publish(deviceId, results)
      // One at a time: sshd limits concurrent sessions per connection (MaxSessions, default 10).
      for (const check of checks) {
        const res = await this.exec(deviceId, buildCommand(check), !!check.sudo, CHECK_TIMEOUT_MS)
        const result = judge(check, res)
        results = results.map((r) => (r.checkId === check.id ? result : r))
        this.publish(deviceId, results)
      }
      this.publish(deviceId, results, Date.now())
    } finally {
      this.running.delete(deviceId)
    }
  }

  async probe(deviceId: string, check: CoreCheck): Promise<ProbeResult> {
    const m = measure(await this.exec(deviceId, buildCommand(check), !!check.sudo, CHECK_TIMEOUT_MS))
    if (m.missing) return { error: check.type === 'fileCount' ? 'Directory not found' : 'Path not found' }
    return m.error ? { error: m.error } : { actual: m.actual }
  }

  private publishIdle(device: DeviceConfig): void {
    const ids = new Set(deviceCores(this.source, device).map((c) => c.id))
    const current = this.results.get(device.id)
    this.publish(device.id, (current?.results ?? []).filter((r) => ids.has(r.checkId)), current?.lastRun)
  }

  private publish(deviceId: string, results: CheckResult[], lastRun?: number): void {
    const entry: DeviceChecks = { deviceId, results, lastRun: lastRun ?? this.results.get(deviceId)?.lastRun }
    this.results.set(deviceId, entry)
    this.emit(entry)
  }
}
