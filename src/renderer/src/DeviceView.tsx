import { useEffect, useRef, useState } from 'react'
import { actionParams, indexActions, paramsText } from '../../shared/actionTree'
import { deviceCores, programOf } from '../../shared/checkTree'
import { programActions } from '../../shared/functionTree'
import type {
  Action,
  ActionRun,
  AppConfig,
  CustomButton,
  DeviceChecks,
  DeviceConfig,
  DeviceStatus,
  ExecResult,
  StepRun
} from '../../shared/types'
import { ActionDialog } from './ActionsPage'
import { api, errorText, stateLabel } from './api'
import CheckList, { summaryText } from './CheckList'
import { CheckDialog } from './ChecksPage'
import CustomActionDialog from './CustomActionDialog'
import FileBrowser from './FileBrowser'
import { EditIcon, LeftPanelIcon, RightPanelIcon } from './icons'
import RunParamsDialog from './RunParamsDialog'
import Terminal, { type TerminalHandle } from './Terminal'

interface Props {
  device: DeviceConfig
  status?: DeviceStatus
  buttons: CustomButton[]
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** Saves edits made in the inspect dialogs (expert mode). */
  onSave(config: AppConfig): Promise<void>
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

const FILES_KEY = 'jm.deviceFiles'
const PANEL_KEY = 'jm.devicePanel'
const FILES_WIDTH_KEY = 'jm.filesWidth'
const PANEL_WIDTH_KEY = 'jm.panelWidth'
/** Narrowest the side bars and the terminal between them can be dragged. */
const MIN_FILES = 180
const MIN_PANEL = 260
const MIN_TERMINAL = 240

/** A boolean remembered in localStorage, shared by all device tabs. */
function useStoredFlag(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(() => {
    const stored = localStorage.getItem(key)
    return stored === null ? fallback : stored === '1'
  })
  useEffect(() => {
    const sync = (e: Event): void => {
      if ((e as CustomEvent<string>).detail === key) setValue(localStorage.getItem(key) === '1')
    }
    window.addEventListener('jm-flag', sync)
    return () => window.removeEventListener('jm-flag', sync)
  }, [key])
  const set = (v: boolean): void => {
    localStorage.setItem(key, v ? '1' : '0')
    window.dispatchEvent(new CustomEvent('jm-flag', { detail: key }))
  }
  return [value, set]
}

/** A side bar width in px remembered in localStorage and shared by all device tabs; null: the default width. */
function useStoredWidth(key: string): [number | null, (v: number | null) => void, (v: number | null) => void] {
  const read = (): number | null => Number(localStorage.getItem(key)) || null
  const [value, setValue] = useState(read)
  useEffect(() => {
    const sync = (e: Event): void => {
      if ((e as CustomEvent<string>).detail === key) setValue(read())
    }
    window.addEventListener('jm-flag', sync)
    return () => window.removeEventListener('jm-flag', sync)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const persist = (v: number | null): void => {
    if (v === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(Math.round(v)))
    window.dispatchEvent(new CustomEvent('jm-flag', { detail: key }))
  }
  return [value, setValue, persist]
}

/** The drag handle between a side bar and the terminal. Double-click restores the default width. */
function Splitter(props: {
  side: 'left' | 'right'
  min: number
  onResize(width: number): void
  onDone(width: number | null): void
}): React.JSX.Element {
  const { side, min, onResize, onDone } = props
  const start = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const handle = e.currentTarget
    const panel = (side === 'left' ? handle.previousElementSibling : handle.nextElementSibling) as HTMLElement | null
    const body = handle.parentElement
    if (!panel || !body) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const startWidth = panel.getBoundingClientRect().width
    const others = [...body.children]
      .filter((c): c is HTMLElement => c instanceof HTMLElement && c !== panel && c.matches('.files, .side') && !c.hidden)
      .reduce((n, c) => n + c.getBoundingClientRect().width, 0)
    const max = Math.max(min, body.clientWidth - others - MIN_TERMINAL)
    let width = startWidth
    handle.classList.add('dragging')
    document.body.classList.add('col-resizing')
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      width = Math.min(max, Math.max(min, startWidth + (side === 'left' ? dx : -dx)))
      onResize(width)
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      handle.classList.remove('dragging')
      document.body.classList.remove('col-resizing')
      onDone(width)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  return (
    <div
      className={`splitter ${side}`}
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize; double-click for the default width"
      onPointerDown={start}
      onDoubleClick={() => onDone(null)}
    />
  )
}

type Inspected = { kind: 'check'; id: string } | { kind: 'action'; id: string }

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

interface LogEntry {
  id: string
  label: string
  command: string
  at: Date
  result?: ExecResult
}

export default function DeviceView(props: Props): React.JSX.Element {
  const { device, status, buttons, config, statuses, onSave, checkResults, actionRun, active } = props
  const source = config
  const expert = config.expertMode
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
  const [showFiles, setShowFiles] = useStoredFlag(FILES_KEY, true)
  const [showPanel, setShowPanel] = useStoredFlag(PANEL_KEY, false)
  const [filesWidth, setFilesWidth, saveFilesWidth] = useStoredWidth(FILES_WIDTH_KEY)
  const [panelWidth, setPanelWidth, savePanelWidth] = useStoredWidth(PANEL_WIDTH_KEY)
  const [inspected, setInspected] = useState<Inspected | null>(null)
  const online = status?.state === 'online'
  const failedChecks = checkResults?.results.filter((r) => r.state === 'fail' || r.state === 'error').length ?? 0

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
        <div className="panel-toggles">
          <button
            className={`icon-button ${showFiles ? 'on' : ''}`}
            aria-pressed={showFiles}
            title={showFiles ? 'Hide files' : 'Show files on the device'}
            onClick={() => setShowFiles(!showFiles)}
          >
            <LeftPanelIcon />
          </button>
          <button
            className={`icon-button ${showPanel ? 'on' : ''}`}
            aria-pressed={showPanel}
            title={`${showPanel ? 'Hide' : 'Show'} checks, actions, commands and output${busy ? ' (an action is running)' : ''}`}
            onClick={() => setShowPanel(!showPanel)}
          >
            <RightPanelIcon />
            {!showPanel && (busy || checking) && <span className="toggle-badge running" />}
            {!showPanel && !busy && !checking && (failedChecks > 0 || actionRun?.state === 'fail') && <span className="toggle-badge fail" />}
          </button>
        </div>
      </div>

      <div
        className="device-body"
        style={
          {
            '--files-w': filesWidth ? `${filesWidth}px` : undefined,
            '--side-w': panelWidth ? `${panelWidth}px` : undefined
          } as React.CSSProperties
        }
      >
        <FileBrowser
          deviceId={device.id}
          online={online}
          hidden={!showFiles}
          onCd={(p) => {
            if (!terminal.current?.run(`cd ${shellQuote(p)}`)) alert('No terminal session is open.')
          }}
        />
        {showFiles && <Splitter side="left" min={MIN_FILES} onResize={setFilesWidth} onDone={saveFilesWidth} />}
        <Terminal ref={terminal} deviceId={device.id} online={online} active={active} />
        {showPanel && <Splitter side="right" min={MIN_PANEL} onResize={setPanelWidth} onDone={savePanelWidth} />}

        <aside className="side" hidden={!showPanel}>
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
            <CheckList
              source={source}
              device={device}
              results={checkResults}
              onInspect={expert ? (id) => setInspected({ kind: 'check', id }) : undefined}
            />
          </section>

          <section>
            <h4>Actions</h4>
            {actions.length === 0 && (
              <div className="muted small">{program ? `${program.name} has no actions yet.` : 'No program'}</div>
            )}
            {actions.length > 0 && (
              <div className="button-grid">
                {actions.map((a) => (
                  <div key={a.id} className={`action-cell ${expert ? 'inspectable' : ''}`}>
                    <button
                      className="action-button"
                      disabled={!online || busy}
                      title={busy ? 'Another action is running' : `${a.name} · ${a.steps.length} step(s)`}
                      onClick={() => runAction(a)}
                    >
                      {a.name}
                    </button>
                    {expert && (
                      <button
                        className="inspect-button"
                        title={`Edit ${a.name}`}
                        aria-label={`Edit ${a.name}`}
                        onClick={() => setInspected({ kind: 'action', id: a.id })}
                      >
                        <EditIcon size={14} />
                      </button>
                    )}
                  </div>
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

      {inspected && <InspectDialog inspected={inspected} config={config} statuses={statuses} onSave={onSave} onClose={() => setInspected(null)} />}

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

/** Expert mode: the check or action of a device's program, opened in its edit dialog from the device screen. */
function InspectDialog(props: {
  inspected: Inspected
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element | null {
  const { inspected, config, statuses, onSave, onClose } = props
  // Looked up once: after a removal the dialog closes itself, and a re-lookup would find nothing.
  const [found] = useState(() =>
    inspected.kind === 'check'
      ? { check: config.checks.find((c) => c.id === inspected.id) }
      : { fn: config.functions.find((f) => f.id === inspected.id), action: config.actions.find((a) => a.id === inspected.id) }
  )
  if ('check' in found)
    return found.check ? <CheckDialog config={config} statuses={statuses} check={found.check} onSave={onSave} onClose={onClose} /> : null
  if (found.fn) return <CustomActionDialog config={config} statuses={statuses} fn={found.fn} onSave={onSave} onClose={onClose} />
  return found.action ? <ActionDialog config={config} action={found.action} onSave={onSave} onClose={onClose} /> : null
}