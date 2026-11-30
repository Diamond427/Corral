import { useRef, useState } from 'react'
import { deviceCores, programOf, type CheckSource } from '../../shared/checkTree'
import type { CustomButton, DeviceChecks, DeviceConfig, DeviceStatus, ExecResult } from '../../shared/types'
import { api, formatUptime, stateLabel } from './api'
import CheckList, { summaryText } from './CheckList'
import Terminal, { type TerminalHandle } from './Terminal'

interface Props {
  device: DeviceConfig
  status?: DeviceStatus
  buttons: CustomButton[]
  source: CheckSource
  checkResults?: DeviceChecks
  onBack(): void
}

interface LogEntry {
  id: string
  label: string
  command: string
  at: Date
  result?: ExecResult
}

export default function DeviceView(props: Props): React.JSX.Element {
  const { device, status, buttons, source, checkResults, onBack } = props
  const terminal = useRef<TerminalHandle>(null)
  const program = programOf(source, device)
  const hasChecks = deviceCores(source, device).length > 0
  const checking = checkResults?.results.some((r) => r.state === 'running') ?? false
  const [log, setLog] = useState<LogEntry[]>([])
  const [adhoc, setAdhoc] = useState('')
  const online = status?.state === 'online'

  const exec = async (label: string, command: string, sudo?: boolean): Promise<void> => {
    const id = crypto.randomUUID()
    setLog((prev) => [{ id, label, command, at: new Date() }, ...prev].slice(0, 50))
    const result = await api.exec(device.id, command, sudo)
    setLog((prev) => prev.map((e) => (e.id === id ? { ...e, result } : e)))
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
    <div className="device-view">
      <div className="device-head">
        <button onClick={onBack}>← Back</button>
        <div>
          <div className="name">
            {device.name} <span className={`badge ${status?.state ?? 'offline'}`}>{stateLabel(status)}</span>{' '}
            <span className={`small ${program ? 'program-name' : 'muted'}`}>{program ? program.name : 'No program'}</span>
          </div>
          <div className="muted small">
            {device.username}@{device.host}:{device.port}
            {status?.model ? ` · ${status.model}` : ''}
            {status?.l4t ? ` · L4T ${status.l4t}` : ''}
            {online ? ` · CPU ${status?.cpuPercent ?? '–'}% · GPU ${status?.gpuPercent ?? '–'}%` : ''}
            {online && status?.maxTempC !== undefined ? ` · ${status.maxTempC.toFixed(0)}°C` : ''}
            {online ? ` · up ${formatUptime(status?.uptimeSec)}` : ''}
          </div>
          {status?.error && !online && <div className="card-error small">{status.error}</div>}
        </div>
        <div className="spacer" />
        <button onClick={() => void api.reconnect(device.id)}>Reconnect</button>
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
        <Terminal ref={terminal} deviceId={device.id} online={online} />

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
            <CheckList source={source} device={device} results={checkResults} mode="full" />
          </section>

          <section>
            <h4>Actions</h4>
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
    </div>
  )
}
