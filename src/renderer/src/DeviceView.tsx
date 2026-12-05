import { useRef, useState } from 'react'
import { actionParams, indexActions, paramsText } from '../../shared/actionTree'
import { deviceCores, programOf, type Catalog } from '../../shared/checkTree'
import { programActions } from '../../shared/functionTree'
import type {
  Action,
  ActionRun,
  CustomButton,
  DeviceChecks,
  DeviceConfig,
  DeviceStatus,
  ExecResult,
  StepRun
} from '../../shared/types'
import { api, errorText, stateLabel } from './api'
import CheckList, { summaryText } from './CheckList'
import RunParamsDialog from './RunParamsDialog'
import Terminal, { type TerminalHandle } from './Terminal'

interface Props {
  device: DeviceConfig
  status?: DeviceStatus
  buttons: CustomButton[]
  source: Catalog
  checkResults?: DeviceChecks
  actionRun?: ActionRun
  /** Inactive tabs stay mounted but hidden, so their terminal sessions keep running. */
  active: boolean
}

const STEP_ICON: Record<StepRun['state'], string> = { pending: '○', running: '…', pass: '✓', fail: '✗', skipped: '–' }
function RunView({ run }: { run: ActionRun }): React.JSX.Element {
  const failedAt = run.steps.findIndex((s) => s.state === 'fail')
  const label =
    run.state === 'running'
      ? run.stopping
        ? 'Stopping after this step…'
        : 'Running…'
      : run.state === 'pass'
        ? 'Done'
        : run.state === 'stopped'
          ? 'Stopped'
          : `Failed at step ${failedAt + 1}`
  const took = run.finishedAt ? ` · ${((run.finishedAt - run.startedAt) / 1000).toFixed(1)}s` : ''
  return (
    <div className={`run run-${run.state}`}>
      <div className="log-title">
        <b>{run.name}</b>
        <span className={`run-state ${run.state}`}>{label}</span>
        <span className="muted small">
          {new Date(run.startedAt).toLocaleTimeString()}
          {took}
        </span>
        {run.params && (
          <span className="run-params small mono" title={paramsText(run.params)}>
            {paramsText(run.params)}
          </span>
        )}
        <div className="spacer" />
        {run.state === 'running' && (
          <button disabled={run.stopping} onClick={() => void api.stopAction(run.runId)}>
            Stop
          </button>
        )}
      </div>
      <ol className="run-steps">
        {run.steps.map((s, i) => (
          <li key={i} className={`check ${s.state}`}>
            <span className="check-icon">{STEP_ICON[s.state]}</span>
            <span className="check-name">{s.label}</span>
            {s.message && <span className={s.state === 'fail' ? 'check-msg' : 'step-msg muted small'}>{s.message}</span>}
            {s.output && (
              <details className="step-output" open={s.state === 'fail'}>
                <summary className="muted small">Output</summary>
                <pre className="output">{s.output}</pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

interface LogEntry {
  id: string
  label: string
  command: string
  at: Date
  result?: ExecResult
}

export default function DeviceView(props: Props): React.JSX.Element {
  const { device, status, buttons, source, checkResults, actionRun, active } = props
  const terminal = useRef<TerminalHandle>(null)
  const program = programOf(source, device)
  const actionIndex = indexActions(programActions(source))
  const actions = (program?.actionIds ?? []).map((id) => actionIndex.get(id)).filter((a): a is Action => !!a)
  const busy = actionRun?.state === 'running'
  const hasChecks = deviceCores(source, device).length > 0
  const checking = checkResults?.results.some((r) => r.state === 'running') ?? false
  const [log, setLog] = useState<LogEntry[]>([])
  const [adhoc, setAdhoc] = useState('')
  const [asking, setAsking] = useState<Action | null>(null)
  const online = status?.state === 'online'

  const exec = async (label: string, command: string, sudo?: boolean): Promise<void> => {
    const id = crypto.randomUUID()
    setLog((prev) => [{ id, label, command, at: new Date() }, ...prev].slice(0, 50))
    const result = await api.exec(device.id, command, sudo)
    setLog((prev) => prev.map((e) => (e.id === id ? { ...e, result } : e)))
  }

  const start = async (a: Action, params?: Record<string, string>): Promise<void> => {
    try {
      await api.runAction(device.id, a.id, params)
    } catch (err) {
      alert(errorText(err))
    }
  }

  // The parameter dialog doubles as the "Ask first" confirmation.
  const runAction = (a: Action): void => {
    if (actionParams(a, source).length > 0) return setAsking(a)
    if (a.confirm && !confirm(`Run "${a.name}" on ${device.name}?`)) return
    void start(a)
  }

  const press = (b: CustomButton): void => {
    if (b.confirm && !confirm(`Run "${b.label}" on ${device.name}?\n\n${b.command}`)) return
    if (b.target === 'terminal') {
      if (!terminal.current?.run(b.command)) alert('No terminal session is open.')
    } else {
      void exec(b.label, b.command, b.sudo)
    }
  }

  return (
    <div className="device-view" hidden={!active}>
      <div className="device-head">
        <div>
          <div className="name">
            <span className={`dot ${status?.state ?? 'offline'}`} title={stateLabel(status)} /> {device.name}{' '}
            <span className={`small ${program ? 'program-name' : 'muted'}`}>{program ? program.name : 'No program'}</span>
          </div>
          <div className="muted small">
            {device.username}@{device.host}:{device.port}
          </div>
          {status?.error && <div className="card-error small">{status.error}</div>}
        </div>
        <div className="spacer" />
        {status?.error?.includes('Host key') && (
          <button
            className="danger"
            onClick={() =>
              confirm('Trust the new host key for this device? Only do this if you know it was reflashed.') &&
              void api.forgetHostKey(device.id)
            }
          >
            Forget host key
          </button>
        )}
      </div>

      <div className="device-body">
        <Terminal ref={terminal} deviceId={device.id} online={online} active={active} />

        <aside className="side">
          <section>
            <div className="log-head">
              <h4>
                Checks <span className="muted small">{summaryText(source, device, checkResults)}</span>
              </h4>
              <button
                className="primary"
                disabled={!online || checking || !hasChecks}
                onClick={() => void api.runChecks(device.id)}
              >
                {checking ? 'Checking…' : 'Run checks'}
              </button>
            </div>
            <CheckList source={source} device={device} results={checkResults} />
          </section>

          <section>
            <h4>Actions</h4>
            {actions.length === 0 && (
              <div className="muted small">{program ? `${program.name} has no actions yet.` : 'No program'}</div>
            )}
            {actions.length > 0 && (
              <div className="button-grid">
                {actions.map((a) => (
                  <button
                    key={a.id}
                    className="action-button"
                    disabled={!online || busy}
                    title={busy ? 'Another action is running' : `${a.name} · ${a.steps.length} step(s)`}
                    onClick={() => runAction(a)}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            )}
            {actionRun && <RunView run={actionRun} />}
          </section>

          <section>
            <h4>Commands</h4>
            <div className="button-grid">
              {buttons.map((b) => (
                <button
                  key={b.id}
                  className={b.confirm ? 'danger' : ''}
                  disabled={!online}
                  title={`${b.target === 'terminal' ? 'Types into terminal' : 'Runs in background'}: ${b.command}`}
                  onClick={() => press(b)}
                >
                  {b.label}
                  <span className="tag">{b.target === 'terminal' ? 'term' : b.sudo ? 'sudo' : 'exec'}</span>
                </button>
              ))}
            </div>
            <form
              className="adhoc"
              onSubmit={(e) => {
                e.preventDefault()
                if (!adhoc.trim()) return
                void exec(adhoc, adhoc)
                setAdhoc('')
              }}
            >
              <input placeholder="Run a command in background…" value={adhoc} onChange={(e) => setAdhoc(e.target.value)} />
              <button type="submit" disabled={!online}>
                Run
              </button>
            </form>
          </section>

          <section className="log">
            <div className="log-head">
              <h4>Output</h4>
              {log.length > 0 && <button onClick={() => setLog([])}>Clear</button>}
            </div>
            {log.length === 0 && <div className="muted small">Results of background actions appear here.</div>}
            {log.map((e) => (
              <div key={e.id} className="log-entry">
                <div className="log-title">
                  <span
                    className={`badge ${!e.result ? 'connecting' : e.result.code === 0 ? 'online' : 'error'}`}
                  >
                    {!e.result ? 'running' : e.result.code === 0 ? 'ok' : (e.result.error ?? `exit ${e.result.code}`)}
                  </span>
                  <span>{e.label}</span>
                  <span className="muted small">
                    {e.at.toLocaleTimeString()}
                    {e.result ? ` · ${(e.result.durationMs / 1000).toFixed(1)}s` : ''}
                  </span>
                </div>
                {e.result && <pre className="output">{e.result.stdout + e.result.stderr || '(no output)'}</pre>}
              </div>
            ))}
          </section>
        </aside>
      </div>

      {asking && (
        <RunParamsDialog
          action={asking}
          params={actionParams(asking, source)}
          deviceName={device.name}
          onClose={() => setAsking(null)}
          onRun={(values) => {
            setAsking(null)
            void start(asking, values)
          }}
        />
      )}
    </div>
  )
}
