import { Worker } from 'node:worker_threads'
import { FUNCTION_GLOBALS, FUNCTION_TIMEOUT_SEC, functionParamProblem, resolveArgs } from '../shared/functionTree'
import type { ActionParam, AppConfig, DeviceConfig, ExecResult, FunctionTestResult, JsFunction } from '../shared/types'
import { quotePath, shellQuote } from './shell'

type Exec = (deviceId: string, command: string, sudo: boolean, timeoutMs: number) => Promise<ExecResult>

export interface FunctionOutcome {
  /** False when it threw or could not run. */
  ok: boolean
  value?: unknown
  error?: string
  /** It never got to decide: not found, syntax error, time limit, stopped or crashed. */
  broken?: boolean
  logs: string
  durationMs: number
}

export interface FunctionRun {
  done: Promise<FunctionOutcome>
  cancel(): void
}

export interface Judged {
  state: 'pass' | 'fail' | 'error'
  actual?: string
  message?: string
}

const MAX_LOG = 20_000
const MAX_WRITE = 64 * 1024
const DEFAULT_EXEC_TIMEOUT_SEC = 120

const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

/** false, `{ pass: false }` or a throw fail; anything else passes, and a returned value is shown. */
export function judge(o: FunctionOutcome): Judged {
  if (!o.ok) return { state: o.broken ? 'error' : 'fail', message: o.error }
  const v = o.value
  if (v === false) return { state: 'fail', message: 'Returned false' }
  if (v && typeof v === 'object' && typeof (v as { pass?: unknown }).pass === 'boolean') {
    const r = v as { pass: boolean; value?: unknown; message?: unknown }
    return {
      state: r.pass ? 'pass' : 'fail',
      actual: r.value === undefined ? undefined : show(r.value),
      message: typeof r.message === 'string' ? r.message : r.pass ? undefined : 'Returned pass: false'
    }
  }
  if (v === true || v === undefined || v === null) return { state: 'pass' }
  return { state: 'pass', actual: show(v) }
}

/** A custom check must decide: true, false or `{ pass }`; a throw fails, any other value is an error. */
export function judgeStrict(o: FunctionOutcome): Judged {
  const v = o.value
  const decided = v === true || v === false || (!!v && typeof v === 'object' && typeof (v as { pass?: unknown }).pass === 'boolean')
  if (!o.ok || decided) return judge(o)
  return { state: 'error', message: `Return true or false (it returned ${v === undefined ? 'nothing' : show(v)})` }
}

// Runs in a worker thread, so a stuck loop can be ended. Device calls are relayed to the main process.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
const { inspect } = require('node:util')
const waiting = new Map()
let seq = 0
parentPort.on('message', (m) => {
  const w = waiting.get(m.id)
  if (!w) return
  waiting.delete(m.id)
  if (m.error !== undefined) w.reject(new Error(m.error))
  else w.resolve(m.value)
})
const call = (op, ...args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parentPort.postMessage({ type: 'call', id, op, args })
  })
const text = (v) => (typeof v === 'string' ? v : inspect(v, { depth: 4, breakLength: 120 }))
const log = (...values) => parentPort.postMessage({ type: 'log', text: values.map(text).join(' ') })
const opts = (o) => ({ sudo: !!(o && o.sudo), timeout: o && Number(o.timeout) > 0 ? Number(o.timeout) : undefined })
const device = Object.freeze({
  ...workerData.device,
  exec: (command, o) => call('exec', String(command), opts(o)),
  async run(command, o) {
    const r = await call('exec', String(command), opts(o))
    if (r.code !== 0) {
      const last = (r.stderr || r.stdout).trim().split('\\n').pop()
      throw new Error(last ? last + ' (exit code ' + r.code + ')' : 'Exited with code ' + r.code)
    }
    return r.stdout.replace(/\\s+$/, '')
  },
  readFile: (path, o) => call('readFile', String(path), opts(o)),
  writeFile: (path, content, o) => call('writeFile', String(path), String(content), opts(o)),
  exists: (path, o) => call('exists', String(path), opts(o))
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const quote = (s) => "'" + String(s).replace(/'/g, "'\\\\''") + "'"
const consoleLike = { log, info: log, warn: log, error: log, debug: log }
const plain = (v) => {
  if (v === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(v))
  } catch {
    return String(v)
  }
}
const { names, values, code } = workerData
let fn
try {
  fn = new (async () => {}).constructor(...names, ...${JSON.stringify(FUNCTION_GLOBALS)}, code)
} catch (e) {
  parentPort.postMessage({ type: 'done', error: 'Syntax error: ' + e.message, broken: true })
}
if (fn) {
  const args = Object.freeze({ ...values })
  fn(...names.map((n) => values[n]), args, device, log, sleep, quote, consoleLike).then(
    (value) => parentPort.postMessage({ type: 'done', value: plain(value) }),
    (e) => parentPort.postMessage({ type: 'done', error: e && e.message ? e.message : String(e) })
  )
}
`

type Opts = { sudo: boolean; timeout?: number }

/** Runs functions from checks, action steps and the function dialog. */
export class FunctionRunner {
  private functions: JsFunction[] = []
  private devices: DeviceConfig[] = []

  constructor(private exec: Exec) {}

  configure(config: AppConfig): void {
    this.functions = config.functions
    this.devices = config.devices.map((d) => ({ ...d, username: d.username || config.defaultUsername }))
  }

  run(deviceId: string, functionId: string, args: Record<string, string> | undefined, timeoutMs: number): FunctionRun {
    const fn = this.functions.find((f) => f.id === functionId)
    if (!fn) return settled('This custom action no longer exists')
    return this.start(deviceId, fn, args ?? {}, timeoutMs)
  }

  /** A custom check's own code; its parameters hold their set values. */
  runCode(deviceId: string, code: string, params: ActionParam[] | undefined, timeoutMs: number): FunctionRun {
    return this.start(deviceId, { id: '', name: 'Custom check', code, params }, {}, timeoutMs)
  }

  async test(deviceId: string, fn: JsFunction, args: Record<string, string>, strict = false): Promise<FunctionTestResult> {
    const problem = functionParamProblem(fn)
    const o = problem ? outcome(problem) : await this.start(deviceId, fn, args, FUNCTION_TIMEOUT_SEC * 1000).done
    const j = strict ? judgeStrict(o) : judge(o)
    return {
      verdict: j.state,
      value: o.ok && o.value !== undefined ? JSON.stringify(o.value, null, 2) : undefined,
      message: j.message,
      logs: o.logs,
      durationMs: o.durationMs
    }
  }

  private start(deviceId: string, fn: JsFunction, args: Record<string, string>, timeoutMs: number): FunctionRun {
    const device = this.devices.find((d) => d.id === deviceId)
    if (!device) return settled('Unknown device')
    let values: Record<string, string>
    try {
      values = resolveArgs(fn, args)
    } catch (err) {
      return settled((err as Error).message)
    }

    const started = Date.now()
    let logs = ''
    let finish: (o: Omit<FunctionOutcome, 'logs' | 'durationMs'>) => void = () => {}
    const done = new Promise<FunctionOutcome>((resolve) => {
      let ended = false
      finish = (o) => {
        if (ended) return
        ended = true
        clearTimeout(timer)
        void worker.terminate()
        resolve({ ...o, logs, durationMs: Date.now() - started })
      }
    })

    const worker = new Worker(WORKER, {
      eval: true,
      workerData: {
        names: (fn.params ?? []).map((p) => p.name),
        values,
        code: fn.code,
        device: { id: device.id, name: device.name, host: device.host, user: device.username }
      },
      resourceLimits: { maxOldGenerationSizeMb: 256 }
    })
    const timer = setTimeout(
      () => finish({ ok: false, broken: true, error: `Took longer than ${Math.round(timeoutMs / 1000)}s` }),
      timeoutMs
    )
    const ops = this.ops(deviceId)
    worker.on('message', (m: { type: string; id?: number; op?: string; args?: unknown[]; text?: string } & Partial<FunctionOutcome>) => {
      if (m.type === 'log') {
        logs += (logs ? '\n' : '') + m.text
        if (logs.length > MAX_LOG) logs = '…' + logs.slice(-MAX_LOG)
      } else if (m.type === 'done') {
        finish(m.error !== undefined ? { ok: false, error: m.error, broken: m.broken } : { ok: true, value: m.value })
      } else if (m.type === 'call') {
        const op = ops[m.op as keyof typeof ops] as ((...a: unknown[]) => Promise<unknown>) | undefined
        Promise.resolve()
          .then(() => (op ? op(...(m.args ?? [])) : Promise.reject(new Error(`Unknown call ${m.op}`))))
          .then(
            (value) => worker.postMessage({ id: m.id, value }),
            (err: Error) => worker.postMessage({ id: m.id, error: err.message })
          )
          .catch(() => {})
      }
    })
    worker.on('error', (err: Error) => finish({ ok: false, broken: true, error: err.message }))
    worker.on('exit', () => finish({ ok: false, broken: true, error: 'The custom action stopped unexpectedly' }))

    return { done, cancel: () => finish({ ok: false, broken: true, error: 'Stopped' }) }
  }

  /** What `device.*` does, on the main side. `~/` means the login user's home, also as root. */
  private ops(deviceId: string) {
    const run = async (command: string, o: Opts): Promise<ExecResult> => {
      const res = await this.exec(deviceId, command, o.sudo, (o.timeout ?? DEFAULT_EXEC_TIMEOUT_SEC) * 1000)
      if (res.code === null) throw new Error(res.error ?? 'The command did not finish')
      return res
    }
    const reason = (r: ExecResult): string => r.stderr.trim().split('\n').pop() || `exit code ${r.code}`
    return {
      exec: async (command: string, o: Opts) => {
        const r = await run(command, o)
        return { code: r.code, stdout: r.stdout, stderr: r.stderr }
      },
      readFile: async (path: string, o: Opts) => {
        const r = await run(`cat -- ${quotePath(path)}`, o)
        if (r.code !== 0) throw new Error(`Cannot read ${path}: ${reason(r)}`)
        return r.stdout
      },
      writeFile: async (path: string, content: string, o: Opts) => {
        const bytes = Buffer.from(content, 'utf-8')
        if (bytes.length > MAX_WRITE) throw new Error(`writeFile is for up to 64 KiB; use an Upload step for ${path}`)
        const r = await run(`printf %s ${shellQuote(bytes.toString('base64'))} | base64 -d > ${quotePath(path)}`, o)
        if (r.code !== 0) throw new Error(`Cannot write ${path}: ${reason(r)}`)
      },
      exists: async (path: string, o: Opts) => (await run(`test -e ${quotePath(path)}`, o)).code === 0
    }
  }
}

function outcome(error: string): FunctionOutcome {
  return { ok: false, broken: true, error, logs: '', durationMs: 0 }
}

function settled(error: string): FunctionRun {
  return { done: Promise.resolve(outcome(error)), cancel: () => {} }
}
