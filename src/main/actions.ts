import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_COMMAND_TIMEOUT_SEC,
  actionParams,
  fillParams,
  fillStep,
  flattenAction,
  paramLabel,
  type FlatStep
} from '../shared/actionTree'
import { coreLabel, formatBytes, indexChecks, leaves, uniqueLeaves, type Catalog } from '../shared/checkTree'
import { FUNCTION_TIMEOUT_SEC, programActions } from '../shared/functionTree'
import type { Action, ActionRun, AppConfig, Check, CheckResult, CoreAction, DeviceConfig, FunctionStep, StepRun } from '../shared/types'
import { runCore, type CoreRunner } from './checks'
import type { DeviceManager } from './devices'
import { judge, type FunctionRunner } from './functions'
import type { History } from './history'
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
  /** Ends the current step now, when it is a function. */
  cancel?: () => void
  /** Called with the final run. */
  done?: ((run: ActionRun) => void)[]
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
  private catalog: Catalog = { checks: [], actions: [], programs: [], functions: [] }
  private devices: DeviceConfig[] = []
  private latest = new Map<string, ActionRun>()
  private active = new Map<string, Active>()
  private runner: CoreRunner

  constructor(
    private manager: DeviceManager,
    private functions: FunctionRunner,
    private emit: (run: ActionRun) => void,
    private history: History
  ) {
    this.runner = { exec: manager.exec.bind(manager), functions }
  }

  configure(config: AppConfig): void {
    this.catalog = { checks: config.checks, actions: config.actions, programs: config.programs, functions: config.functions }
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
    a.cancel?.()
  }

  /** Starts the action and returns its run id; progress arrives through `emit`. */
  run(deviceId: string, actionId: string, given: Record<string, string>): string {
    const action = programActions(this.catalog).find((a) => a.id === actionId)
    if (!action) throw new Error('This device or action no longer exists.')
    return this.start(deviceId, action, this.catalog, given, false)
  }

  /** Resolves with the final run once it ends. */
  finished(runId: string): Promise<ActionRun> {
    const a = [...this.active.values()].find((x) => x.run.runId === runId)
    if (!a) return Promise.reject(new Error('This run is not running.'))
    return new Promise((resolve) => (a.done ??= []).push(resolve))
  }

  /** Runs an unsaved action from its dialog; returns the run id. */
  test(deviceId: string, draft: Action, given: Record<string, string>): string {
    const catalog = { ...this.catalog, actions: [...this.catalog.actions.filter((a) => a.id !== draft.id), draft] }
    return this.start(deviceId, draft, catalog, given, true)
  }

  private start(deviceId: string, action: Action, catalog: Catalog, given: Record<string, string>, test: boolean): string {
    const device = this.devices.find((d) => d.id === deviceId)
    if (!device) throw new Error('This device or action no longer exists.')
    if (this.active.has(deviceId)) throw new Error('An action is already running on this device.')
    const values: Record<string, string> = {}
    for (const p of actionParams(action, catalog)) {
      const value = Object.hasOwn(given, p.name) ? String(given[p.name]) : (p.default ?? '')
      if (p.required && !value.trim()) throw new Error(`Enter a value for ${paramLabel(p)}.`)
      values[p.name] = value
    }
    const steps = flattenAction(action, catalog).map((s): FlatStep => {
      if ('action' in s) return { label: fillParams(s.label, values), action: fillStep(s.action, values) }
      if ('fn' in s) {
        const args = Object.fromEntries(Object.entries(s.fn.args).map(([k, v]) => [k, fillParams(v, values)]))
        return { label: fillParams(s.label, values), fn: { ...s.fn, args } }
      }
      return s
    })
    const hasParams = Object.keys(values).length > 0
    const active: Active = {
      stop: false,
      run: {
        runId: randomUUID(),
        deviceId,
        actionId: action.id,
        name: action.name,
        state: 'running',
        startedAt: Date.now(),
        params: hasParams ? values : undefined,
        steps: steps.map(
          (s): StepRun => ({ label: s.label, type: 'check' in s ? 'check' : 'fn' in s ? 'function' : s.action.type, state: 'pending' })
        ),
        test: test || undefined
      }
    }
    this.active.set(deviceId, active)
    this.publish(active, {})
    void this.execute(active, steps, device)
    return active.run.runId
  }

  private publish(a: Active, patch: Partial<ActionRun>): void {
    a.run = { ...a.run, ...patch }
    if (!a.run.test) this.latest.set(a.run.deviceId, a.run)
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
        outcome =
          'check' in step
            ? await this.check(device, step.check, a.run.test ? undefined : a.run.name)
            : 'fn' in step
              ? await this.callFunction(a, device, step.fn)
              : await this.act(device, step.action, progress)
      } catch (err) {
        outcome = { ok: false, message: (err as Error).message }
      }
      this.setStep(a, i, { state: outcome.ok ? 'pass' : 'fail', message: outcome.message, output: outcome.output })
      if (!outcome.ok) {
        state = a.stop ? 'stopped' : 'fail'
        break
      }
    }
    const finished = a.run.steps.map((s): StepRun => (s.state === 'pending' ? { ...s, state: 'skipped' } : s))
    this.publish(a, { state, steps: finished, finishedAt: Date.now(), stopping: undefined })
    this.active.delete(device.id)
    for (const resolve of a.done ?? []) resolve(a.run)
    if (a.run.test) return
    const failedAt = finished.findIndex((s) => s.state === 'fail')
    const failed = finished[failedAt]
    this.history.record('action', a.run.actionId, {
      at: a.run.finishedAt!,
      deviceId: device.id,
      state,
      message: failed
        ? `Step ${failedAt + 1}, ${failed.label}: ${failed.message ?? 'failed'}`
        : state === 'stopped'
          ? 'Stopped'
          : undefined,
      tookMs: a.run.finishedAt! - a.run.startedAt,
      params: a.run.params
    })
  }

  /** Without `via` (a test run) the results are not recorded. */
  private async check(device: DeviceConfig, check: Check, via?: string): Promise<Outcome> {
    const cores = uniqueLeaves(leaves(check, indexChecks(this.catalog.checks))).map((l) => l.core)
    if (cores.length === 0) return { ok: true, message: 'Nothing to check' }
    const startedAt = Date.now()
    const lines: string[] = []
    const results: CheckResult[] = []
    let passed = 0
    let failure: string | undefined
    for (const core of cores) {
      const r = await runCore(this.runner, device.id, core)
      results.push(r)
      lines.push(`${ICON[r.state]} ${coreLabel(core)}${r.message ? `: ${r.message}` : ''}`)
      if (r.state === 'pass') passed++
      else failure ??= `${coreLabel(core)}: ${r.message ?? r.state}`
    }
    if (via) this.history.recordChecks(device, results, startedAt, via)
    return { ok: !failure, message: failure ?? `${passed}/${cores.length} passed`, output: lines.join('\n') }
  }

  private async callFunction(a: Active, device: DeviceConfig, step: FunctionStep): Promise<Outcome> {
    const own = this.catalog.functions.find((f) => f.id === step.functionId)?.timeoutSec
    const run = this.functions.run(device.id, step.functionId, step.args, (step.timeoutSec ?? own ?? FUNCTION_TIMEOUT_SEC) * 1000)
    a.cancel = run.cancel
    try {
      const o = await run.done
      const j = judge(o)
      return {
        ok: j.state === 'pass',
        message: j.actual ?? j.message ?? `Done in ${seconds(o.durationMs)}`,
        output: o.logs ? tail(o.logs) : undefined
      }
    } finally {
      a.cancel = undefined
    }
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
