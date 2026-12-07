import { paramsText } from '../../shared/actionTree'
import type { ActionRun, StepRun } from '../../shared/types'
import { api } from './api'

const STEP_ICON: Record<StepRun['state'], string> = { pending: '○', running: '…', pass: '✓', fail: '✗', skipped: '–' }

/** An action run as it happens: its state, a Stop button, and each step with its message and output. */
export default function RunView({ run }: { run: ActionRun }): React.JSX.Element {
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
            {s.message && (
              <span className={s.state === 'fail' ? 'check-msg' : 'step-msg muted small'}>{s.message}</span>
            )}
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
