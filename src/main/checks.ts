import { OPERATOR_SIGN, deviceCores, expectedBytes, formatBytes, type CheckSource } from '../shared/checkTree'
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
import { FUNCTION_TIMEOUT_SEC } from '../shared/functionTree'
import { judge as judgeFunction, judgeStrict, type FunctionRunner } from './functions'
import { quotePath, shellQuote } from './shell'

const MISSING = '@@MISSING'
const CHECK_TIMEOUT_MS = 120_000

export type Exec = (deviceId: string, command: string, sudo: boolean, timeoutMs: number) => Promise<ExecResult>

export interface CoreRunner {
  exec: Exec
  functions: FunctionRunner
}

export async function runCore(runner: CoreRunner, deviceId: string, check: CoreCheck): Promise<CheckResult> {
  if (check.type === 'function') {
    const outcome = await runner.functions.run(deviceId, check.functionId ?? '', check.args, FUNCTION_TIMEOUT_SEC * 1000).done
    return { checkId: check.id, ...judgeFunction(outcome), at: Date.now() }
  }
  if (check.type === 'script') {
    const outcome = await runner.functions.runCode(deviceId, check.code ?? '', check.params, FUNCTION_TIMEOUT_SEC * 1000).done
    return { checkId: check.id, ...judgeStrict(outcome), at: Date.now() }
  }
  return judge(check, await runner.exec(deviceId, buildCommand(check), !!check.sudo, CHECK_TIMEOUT_MS))
}

// cksum prints "CRC BYTES NAME", the others "HASH  NAME"; only the first field is kept.
const HASH_TOOLS = { cksum: 'cksum', md5: 'md5sum', sha256: 'sha256sum' } as const

function findFiles(check: CoreCheck): string {
  const depth = check.recursive ? '' : ' -maxdepth 1'
  const name = check.pattern?.trim() ? ` -name ${shellQuote(check.pattern.trim())}` : ''
  return `-mindepth 1${depth} -type f${name}`
}

/**
 * fileSize prints "F<TAB>bytes" for a file, or for a directory
 * "D<TAB>files<TAB>failing<TAB>smallest<TAB>largest<TAB>smallest name<TAB>largest name".
 */
function sizeCommand(check: CoreCheck): string {
  const op = check.operator ?? 'eq'
  const limit = expectedBytes(check) ?? -1
  const fails = `(op=="eq"&&$1!=t)||(op=="gte"&&$1<t)||(op=="lte"&&$1>t)`
  const awk =
    `awk -F'\\t' -v op=${op} -v t=${limit} ` +
    `'NR==1{lo=hi=$1;lf=hf=$2} $1<lo{lo=$1;lf=$2} $1>hi{hi=$1;hf=$2} {if(${fails})bad++} ` +
    `END{printf "D\\t%d\\t%d\\t%s\\t%s\\t%s\\t%s\\n",NR,bad,lo,hi,lf,hf}'`
  return [
    `p=${quotePath(check.path)}`,
    `if [ -f "$p" ]; then printf 'F\\t%s\\n' "$(stat -c %s -- "$p")"`,
    `elif [ -d "$p" ]; then find "$p" ${findFiles(check)} -printf '%s\\t%P\\n' | ${awk}`,
    `else echo ${MISSING}; fi`
  ].join('; ')
}

export function buildCommand(check: CoreCheck): string {
  if (check.type === 'checksum') {
    const tool = HASH_TOOLS[check.algorithm ?? 'cksum']
    return [
      `p=${quotePath(check.path)}`,
      `if [ -f "$p" ]; then ${tool} -- "$p" | cut -d' ' -f1`,
      `elif [ -d "$p" ]; then cd "$p" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r ${tool} -- | ${tool} | cut -d' ' -f1`,
      `else echo ${MISSING}; fi`
    ].join('; ')
  }
  if (check.type === 'fileSize') return sizeCommand(check)
  return [
    `d=${quotePath(check.path)}`,
    `if [ -d "$d" ]; then find "$d" ${findFiles(check)} -printf . | wc -c`,
    `else echo ${MISSING}; fi`
  ].join('; ')
}

type SizeOutput =
  | { kind: 'file'; bytes: number }
  | { kind: 'dir'; files: number; failing: number; smallest: number; largest: number; smallestName: string; largestName: string }

function parseSize(actual: string): SizeOutput | null {
  const [tag, ...f] = actual.split('\t')
  if (tag === 'F' && /^\d+$/.test(f[0] ?? '')) return { kind: 'file', bytes: Number(f[0]) }
  if (tag !== 'D' || !/^\d+$/.test(f[0] ?? '')) return null
  return {
    kind: 'dir',
    files: Number(f[0]),
    failing: Number(f[1] || 0),
    smallest: Number(f[2] || 0),
    largest: Number(f[3] || 0),
    smallestName: f[4] ?? '',
    largestName: f[5] ?? ''
  }
}

function sizeSummary(s: SizeOutput): string {
  if (s.kind === 'file') return formatBytes(s.bytes)
  if (s.files === 0) return 'no matching files'
  const range = s.smallest === s.largest ? formatBytes(s.smallest) : `${formatBytes(s.smallest)} to ${formatBytes(s.largest)}`
  return `${s.files} file(s), ${range}`
}

function judgeSize(check: CoreCheck, actual: string, at: number): CheckResult {
  const s = parseSize(actual)
  const base = { checkId: check.id, at }
  if (!s) return { ...base, state: 'error', actual, message: 'Unexpected output' }
  const shown = sizeSummary(s)
  const expected = expectedBytes(check)
  if (expected === undefined) return { ...base, state: 'error', actual: shown, message: 'No expected size set' }
  const op = check.operator ?? 'eq'
  const want = `${OPERATOR_SIGN[op]} ${formatBytes(expected)}`
  if (s.kind === 'file') {
    const ok = op === 'eq' ? s.bytes === expected : op === 'gte' ? s.bytes >= expected : s.bytes <= expected
    return { ...base, state: ok ? 'pass' : 'fail', actual: shown, message: ok ? undefined : `${shown}, expected ${want}` }
  }
  if (s.files === 0) return { ...base, state: 'fail', actual: shown, message: 'No matching files' }
  if (s.failing === 0) return { ...base, state: 'pass', actual: shown }
  const small = op === 'gte' || (op === 'eq' && s.smallest !== expected)
  const [name, bytes] = small ? [s.smallestName, s.smallest] : [s.largestName, s.largest]
  return {
    ...base,
    state: 'fail',
    actual: shown,
    message: `${s.failing} of ${s.files} file(s) not ${want}, e.g. ${name} (${formatBytes(bytes)})`
  }
}

/** The size to expect so that the device as it is now passes. */
function capturedSize(check: CoreCheck, actual: string): ProbeResult {
  const s = parseSize(actual)
  if (!s) return { error: 'Unexpected output' }
  if (s.kind === 'file') return { actual: String(s.bytes) }
  if (s.files === 0) return { error: 'No matching files in the directory' }
  const op = check.operator ?? 'eq'
  if (op === 'gte') return { actual: String(s.smallest) }
  if (op === 'lte') return { actual: String(s.largest) }
  if (s.smallest !== s.largest)
    return { error: `Files are ${formatBytes(s.smallest)} to ${formatBytes(s.largest)}; choose "at least" or "at most"` }
  return { actual: String(s.smallest) }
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

  if (check.type === 'fileSize') return judgeSize(check, actual, at)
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
    private runner: CoreRunner,
    private emit: (checks: DeviceChecks) => void,
    private onFinished: (device: DeviceConfig, results: CheckResult[], startedAt: number) => void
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
    const startedAt = Date.now()
    try {
      const previous = new Map((this.results.get(deviceId)?.results ?? []).map((r) => [r.checkId, r]))
      let results: CheckResult[] = checks.map((c) => ({
        ...(previous.get(c.id) ?? { checkId: c.id, at: Date.now() }),
        state: 'running'
      }))
      this.publish(deviceId, results)
      // One at a time: sshd limits concurrent sessions per connection (MaxSessions, default 10).
      for (const check of checks) {
        const result = await runCore(this.runner, deviceId, check)
        results = results.map((r) => (r.checkId === check.id ? result : r))
        this.publish(deviceId, results)
      }
      this.publish(deviceId, results, Date.now())
      this.onFinished(device, results, startedAt)
    } finally {
      this.running.delete(deviceId)
    }
  }

  async probe(deviceId: string, check: CoreCheck): Promise<ProbeResult> {
    if (check.type === 'function' || check.type === 'script') return { error: 'This check has no expected value to capture' }
    const m = measure(await this.runner.exec(deviceId, buildCommand(check), !!check.sudo, CHECK_TIMEOUT_MS))
    if (m.missing) return { error: check.type === 'fileCount' ? 'Directory not found' : 'Path not found' }
    if (m.error) return { error: m.error }
    return check.type === 'fileSize' ? capturedSize(check, m.actual!) : { actual: m.actual }
  }

  test(deviceId: string, check: CoreCheck): Promise<CheckResult> {
    return runCore(this.runner, deviceId, check)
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
