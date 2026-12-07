import { useEffect, useRef, useState } from 'react'
import { actionParams, paramLabel } from '../../shared/actionTree'
import { indexChecks, leaves, uniqueLeaves } from '../../shared/checkTree'
import type { Action, ActionRun, AppConfig, Check, CheckResult, DeviceConfig } from '../../shared/types'
import { api, errorText } from './api'
import { CheckTree } from './CheckList'
import RunView from './RunView'
import { Hint } from './verbose'

/** Device choice and the Run / Stop button at the top of a Test tab. */
function RunBar(props: {
  online: DeviceConfig[]
  deviceId: string | undefined
  onDevice(id: string): void
  running: boolean
  stopping?: boolean
  disabled?: boolean
  what: string
  onRun(): void
  /** Without it a running test shows a disabled "Running…" (its run panel has the Stop button). */
  onStop?(): void
}): React.JSX.Element {
  const { online, deviceId, onDevice, running, stopping, disabled, what, onRun, onStop } = props
  return (
    <>
      <label>Device</label>
      <div className="row">
        <select
          value={deviceId ?? ''}
          disabled={online.length === 0 || running}
          onChange={(e) => onDevice(e.target.value)}
        >
          {online.length === 0 && <option value="">no device online</option>}
          {online.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        {running && !onStop ? (
          <button className="primary" disabled>
            Running…
          </button>
        ) : running ? (
          <button disabled={stopping} onClick={onStop}>
            {stopping ? 'Stopping…' : 'Stop'}
          </button>
        ) : (
          <button className="primary" disabled={!deviceId || disabled} onClick={onRun}>
            Run
          </button>
        )}
        <Hint>
          <span className="muted small">runs the {what} as it is now, without saving; not recorded in History</span>
        </Hint>
      </div>
    </>
  )
}

function useDevice(online: DeviceConfig[]): [string | undefined, (id: string) => void] {
  const [deviceId, setDeviceId] = useState('')
  return [online.some((d) => d.id === deviceId) ? deviceId : online[0]?.id, setDeviceId]
}

/**
 * Runs the unsaved check's core checks one by one on a device and shows the results as a tree, with the values
 * found. `problem` (from validation) stops it from running.
 */
export function CheckTest(props: {
  check: Check
  others: Check[]
  online: DeviceConfig[]
  problem: string | null
}): React.JSX.Element {
  const { check, others, online, problem } = props
  const [deviceId, setDeviceId] = useDevice(online)
  const [results, setResults] = useState<Map<string, CheckResult> | null>(null)
  const [tested, setTested] = useState<Check | null>(null)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [took, setTook] = useState<number | null>(null)
  const stop = useRef(false)
  const index = indexChecks([...others, check])

  useEffect(() => () => void (stop.current = true), [])

  const run = async (): Promise<void> => {
    if (!deviceId || problem) return
    const cores = uniqueLeaves(leaves(check, index)).map((l) => l.core)
    const at = Date.now()
    const map = new Map<string, CheckResult>(cores.map((c) => [c.id, { checkId: c.id, state: 'running', at }]))
    stop.current = false
    setTested(check)
    setResults(new Map(map))
    setTook(null)
    setRunning(true)
    try {
      for (const core of cores) {
        if (stop.current) {
          map.delete(core.id)
          continue
        }
        let r: CheckResult
        try {
          r = await api.testCheck(deviceId, core)
        } catch (err) {
          r = { checkId: core.id, state: 'error', message: errorText(err), at: Date.now() }
        }
        map.set(core.id, r)
        setResults(new Map(map))
      }
      setResults(new Map(map))
      setTook(Date.now() - at)
    } finally {
      setRunning(false)
      setStopping(false)
    }
  }

  const values = results ? [...results.values()] : []
  const passed = values.filter((r) => r.state === 'pass').length
  const verdict = running ? null : values.length === 0 ? null : passed === values.length ? 'pass' : 'fail'

  return (
    <>
      <div className="form-grid wide">
        <RunBar
          online={online}
          deviceId={deviceId}
          onDevice={setDeviceId}
          running={running}
          stopping={stopping}
          disabled={!!problem}
          what="check"
          onRun={() => void run()}
          onStop={() => {
            stop.current = true
            setStopping(true)
          }}
        />
        {problem && (
          <>
            <span />
            <span className="msg-error small">{problem}</span>
          </>
        )}
      </div>
      {results && tested && (
        <div className={`panel test-result ${verdict ?? 'running'}`}>
          <div className="log-title">
            {verdict ? (
              <span className={`badge ${verdict === 'pass' ? 'online' : 'error'}`}>
                {verdict === 'pass' ? 'Pass' : 'Fail'}
              </span>
            ) : (
              <span className="badge connecting">{stopping ? 'Stopping…' : 'Running…'}</span>
            )}
            <span>
              {passed}/{values.length} passed
            </span>
            {took !== null && <span className="muted small">{(took / 1000).toFixed(1)}s</span>}
          </div>
          <CheckTree check={tested} index={indexChecks([...others, tested])} results={results} />
        </div>
      )}
    </>
  )
}

/**
 * Runs the unsaved action on a device and follows the run live. It asks for the action's parameters here instead of
 * in a dialog. `problem` (from validation) stops it from running.
 */
export function ActionTest(props: {
  action: Action
  config: AppConfig
  online: DeviceConfig[]
  problem: string | null
}): React.JSX.Element {
  const { action, config, online, problem } = props
  const [deviceId, setDeviceId] = useDevice(online)
  const [values, setValues] = useState<Record<string, string>>({})
  const [run, setRun] = useState<ActionRun | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const runId = useRef<string | null>(null)
  const pendingDevice = useRef<string | undefined>(undefined)
  const params = actionParams(action, {
    ...config,
    actions: [...config.actions.filter((a) => a.id !== action.id), action]
  })
  const running = starting || run?.state === 'running'

  useEffect(
    () =>
      api.onActionRun((r) => {
        // The first updates can arrive before the run id does.
        if (
          r.test &&
          (r.runId === runId.current || (runId.current === 'pending' && r.deviceId === pendingDevice.current))
        ) {
          runId.current = r.runId
          setRun(r)
        }
      }),
    []
  )

  // A test still running when the dialog closes is stopped.
  useEffect(
    () => () => {
      if (runId.current && runId.current !== 'pending') void api.stopAction(runId.current)
    },
    []
  )

  const start = async (): Promise<void> => {
    if (!deviceId || problem) return
    const missing = params.find((p) => p.required && !(values[p.name] ?? p.default ?? '').trim())
    if (missing) return setError(`Enter ${paramLabel(missing)}.`)
    setError('')
    setRun(null)
    setStarting(true)
    runId.current = 'pending'
    pendingDevice.current = deviceId
    const given = Object.fromEntries(params.map((p) => [p.name, values[p.name] ?? p.default ?? '']))
    try {
      runId.current = await api.testAction(
        deviceId,
        { ...action, name: action.name.trim() || 'Untitled action' },
        given
      )
    } catch (err) {
      runId.current = null
      setError(errorText(err))
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <div className="form-grid wide">
        <RunBar
          online={online}
          deviceId={deviceId}
          onDevice={setDeviceId}
          running={running}
          disabled={!!problem}
          what="action"
          onRun={() => void start()}
        />
        {params.map((p) => (
          <label key={p.name} className="contents">
            <span title={`{${p.name}}`}>
              {paramLabel(p)}
              {p.required && <span className="required"> *</span>}
            </span>
            <input
              className="mono"
              placeholder={p.default}
              value={values[p.name] ?? ''}
              onChange={(e) => {
                setValues((v) => ({ ...v, [p.name]: e.target.value }))
                setError('')
              }}
            />
          </label>
        ))}
        {(problem || error) && (
          <>
            <span />
            <span className="msg-error small">{problem ?? error}</span>
          </>
        )}
      </div>
      {run && <RunView run={run} />}
    </>
  )
}
