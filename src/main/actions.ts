import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_COMMAND_TIMEOUT_SEC, flattenAction, type FlatStep } from '../shared/actionTree'
import { coreLabel, formatBytes, indexChecks, leaves, uniqueLeaves, type Catalog } from '../shared/checkTree'
import type { ActionRun, AppConfig, Check, CoreAction, DeviceConfig, StepRun } from '../shared/types'
import { runCore } from './checks'
import type { DeviceManager } from './devices'
import { quotePath } from './shell'
import { download, sftpPath, upload, type Transferred } from './transfer'

const MAX_OUTPUT = 20_000
const PROGRESS_EVERY_MS = 300
const ICON = { pass: '✓', fail: '✗', error: '!', running: '…' } as const

interface Outcome {
  ok: boolean
  message?: string
  output?: string
}

interface Active {
  run: ActionRun
  stop: boolean
}

const tail = (s: string): string => (s.length > MAX_OUTPUT ? '…' + s.slice(-MAX_OUTPUT) : s)
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

function stamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

/** {device} and {date} in a path on this PC. */
function localPath(p: string, device: DeviceConfig): string {
  return p.trim().replaceAll('{device}', device.name).replaceAll('{date}', stamp())
}

const moved = (t: Transferred): string => `${t.files} file(s), ${formatBytes(t.bytes)}`

/** Runs program actions on request; one at a time per device. */
export class ActionRunner {
  private catalog: Catalog = { checks: [], actions: [], programs: [] }
  private devices: DeviceConfig[] = []
  private latest = new Map<string, ActionRun>()
  private active = new Map<string, Active>()

  constructor(
    private manager: DeviceManager,
    private emit: (run: ActionRun) => void
  ) {}

  configure(config: AppConfig): void {
    this.catalog = { checks: config.checks, actions: config.actions, programs: config.programs }
    this.devices = config.devices
    const ids = new Set(config.devices.map((d) => d.id))
    for (const id of this.latest.keys()) if (!ids.has(id)) this.latest.delete(id)
  }

  /** On lock: running actions fail as their connections close. */
  stopAll(): void {
    for (const a of this.active.values()) a.stop = true
    this.latest.clear()
  }

  all(): ActionRun[] {
    return [...this.latest.values()]
  }

  stop(runId: string): void {
    const a = [...this.active.values()].find((x) => x.run.runId === runId)
    if (!a || a.stop) return
    a.stop = true
    this.publish(a, { stopping: true })
  }

  /** Starts the action and returns; progress arrives through `emit`. */
  run(deviceId: string, actionId: string): void {
    const device = this.devices.find((d) => d.id === deviceId)
    const action = this.catalog.actions.find((a) => a.id === actionId)
    if (!device || !action) throw new Error('This device or action no longer exists.')
    if (this.active.has(deviceId)) throw new Error('An action is already running on this device.')
    const steps = flattenAction(action, this.catalog)
    const active: Active = {
      stop: false,
      run: {
        runId: randomUUID(),
        deviceId,
        actionId,
        name: action.name,
        state: 'running',
        startedAt: Date.now(),
        steps: steps.map((s): StepRun => ({ label: s.label, type: 'check' in s ? 'check' : s.action.type, state: 'pending' }))
      }
    }
    this.active.set(deviceId, active)
    this.publish(active, {})
    void this.execute(active, steps, device)
  }

  private publish(a: Active, patch: Partial<ActionRun>): void {
    a.run = { ...a.run, ...patch }
    this.latest.set(a.run.deviceId, a.run)
    this.emit(a.run)
  }

  private setStep(a: Active, i: number, patch: Partial<StepRun>): void {
    this.publish(a, { steps: a.run.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) })
  }

  private async execute(a: Active, steps: FlatStep[], device: DeviceConfig): Promise<void> {
    let state: ActionRun['state'] = 'pass'
    for (let i = 0; i < steps.length; i++) {
      if (a.stop) {
        state = 'stopped'
        break
      }
      this.setStep(a, i, { state: 'running' })
      let last = 0
      const progress = (message: string): void => {
        if (Date.now() - last < PROGRESS_EVERY_MS) return
        last = Date.now()
        this.setStep(a, i, { message })
      }
      let outcome: Outcome
      try {
        const step = steps[i]
        outcome = 'check' in step ? await this.check(device, step.check) : await this.act(device, step.action, progress)
      } catch (err) {
        outcome = { ok: false, message: (err as Error).message }
      }
      this.setStep(a, i, { state: outcome.ok ? 'pass' : 'fail', message: outcome.message, output: outcome.output })
      if (!outcome.ok) {
        state = 'fail'
        break
      }
    }
    const finished = a.run.steps.map((s): StepRun => (s.state === 'pending' ? { ...s, state: 'skipped' } : s))
    this.publish(a, { state, steps: finished, finishedAt: Date.now(), stopping: undefined })
    this.active.delete(device.id)
  }

  private async check(device: DeviceConfig, check: Check): Promise<Outcome> {
    const cores = uniqueLeaves(leaves(check, indexChecks(this.catalog.checks))).map((l) => l.core)
    if (cores.length === 0) return { ok: true, message: 'Nothing to check' }
    const exec = this.manager.exec.bind(this.manager)
    const lines: string[] = []
    let passed = 0
    let failure: string | undefined
    for (const core of cores) {
      const r = await runCore(exec, device.id, core)
      lines.push(`${ICON[r.state]} ${coreLabel(core)}${r.message ? `: ${r.message}` : ''}`)
      if (r.state === 'pass') passed++
      else failure ??= `${coreLabel(core)}: ${r.message ?? r.state}`
    }
    return { ok: !failure, message: failure ?? `${passed}/${cores.length} passed`, output: lines.join('\n') }
  }

  private async act(device: DeviceConfig, step: CoreAction, progress: (message: string) => void): Promise<Outcome> {
    if (step.type === 'command') {
      const timeoutSec = step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC
      const res = await this.manager.exec(device.id, step.command ?? '', !!step.sudo, timeoutSec * 1000)
      const ok = res.code === 0 && !res.error
      const output = tail(res.stdout + res.stderr)
      const message = res.error ?? (ok ? `Done in ${seconds(res.durationMs)}` : `Exited with code ${res.code}`)
      return { ok, message, output: output || undefined }
    }

    const onBytes = (done: number, total: number): void =>
      progress(`${formatBytes(done)} of ${formatBytes(total)} (${total ? Math.floor((done / total) * 100) : 100}%)`)
    const local = localPath(step.localPath ?? '', device)
    if (!path.isAbsolute(local)) throw new Error(`Use a full path on this PC, such as C:\\Builds (got "${local}")`)
    const remote = (step.remotePath ?? '').trim()
    if (!remote) throw new Error('No path on the device')

    if (step.type === 'upload') {
      if (!step.sudo) {
        const t = await this.manager.withSftp(device.id, (sftp) => upload(sftp, local, sftpPath(remote), onBytes))
        return { ok: true, message: `Uploaded ${moved(t)} to ${remote}` }
      }
      // SFTP cannot write as root, so the files go to a temporary folder and root copies them into place.
      const tmp = `/tmp/jm-upload-${randomUUID()}`
      try {
        const t = await this.manager.withSftp(device.id, (sftp) => upload(sftp, local, tmp, onBytes))
        const dest = quotePath(remote)
        const res = await this.manager.exec(device.id, `mkdir -p ${dest} && cp -a ${tmp}/. ${dest}/`, true, 600_000)
        if (res.code !== 0 || res.error) return { ok: false, message: res.error ?? 'Copying as root failed', output: tail(res.stderr) }
        return { ok: true, message: `Uploaded ${moved(t)} to ${remote} as root` }
      } finally {
        await this.manager.exec(device.id, `rm -rf ${tmp}`, true, 60_000)
      }
    }

    fs.mkdirSync(local, { recursive: true })
    if (!step.sudo) {
      const t = await this.manager.withSftp(device.id, (sftp) => download(sftp, sftpPath(remote), local, onBytes))
      return { ok: true, message: `Downloaded ${moved(t)} to ${local}` }
    }
    // Root copies the files somewhere the login user can read them, then they are downloaded from there.
    const tmp = `/tmp/jm-download-${randomUUID()}`
    try {
      const copy = `mkdir -p ${tmp} && cp -a ${quotePath(remote)} ${tmp}/ && chown -R "$SUDO_USER" ${tmp}`
      const res = await this.manager.exec(device.id, copy, true, 600_000)
      if (res.code !== 0 || res.error) return { ok: false, message: res.error ?? 'Copying as root failed', output: tail(res.stderr) }
      const name = path.posix.basename(remote.replace(/\/+$/, ''))
      const t = await this.manager.withSftp(device.id, (sftp) => download(sftp, `${tmp}/${name}`, local, onBytes))
      return { ok: true, message: `Downloaded ${moved(t)} to ${local} as root` }
    } finally {
      await this.manager.exec(device.id, `rm -rf ${tmp}`, true, 60_000)
    }
  }
}
