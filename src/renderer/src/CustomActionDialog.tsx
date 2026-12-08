import { useEffect, useRef, useState } from 'react'
import { newId } from '../../shared/checkTree'
import { FUNCTION_TIMEOUT_SEC, functionParamProblem, functionUsers, withoutFunction } from '../../shared/functionTree'
import type { AppConfig, DeviceConfig, DeviceStatus, FunctionTestResult, JsFunction } from '../../shared/types'
import { api, errorText } from './api'
import CodeEditor from './CodeEditor'
import FunctionArgs from './FunctionArgs'
import Modal from './Modal'
import ParamsEditor from './ParamsEditor'
import UsageHistoryView, { DialogTabs } from './UsageHistory'
import { Hint, usePlaceholder } from './verbose'

export function customUsedBy(id: string, config: AppConfig): string[] {
  const users = functionUsers(id, config)
  return [
    ...users.programs.map((p) => `program ${p.name}`),
    ...users.checks.map((c) => `check ${c.name}`),
    ...users.actions.map((a) => `action ${a.name}`)
  ]
}

/** Actions and custom actions share names, since both become buttons. */
export function nameTaken(name: string, id: string, config: AppConfig): boolean {
  const key = name.trim().toLowerCase()
  return [...config.actions, ...config.functions].some((x) => x.id !== id && x.name.trim().toLowerCase() === key)
}

type Tab = 'general' | 'code' | 'test' | 'history'
const TABS: [Tab, string][] = [
  ['general', 'General'],
  ['code', 'Code'],
  ['test', 'Test']
]

/** The problem and the tab where it can be fixed. */
function validate(fn: JsFunction, config: AppConfig): [string, Tab] | null {
  const name = fn.name.trim()
  if (!name) return ['Enter a name.', 'general']
  if (nameTaken(name, fn.id, config)) return [`Another action is called "${name}".`, 'general']
  const paramIssue = functionParamProblem(fn)
  if (paramIssue) return [paramIssue, 'general']
  if (fn.timeoutSec !== undefined && !(fn.timeoutSec >= 1)) return ['The time limit must be at least 1 second.', 'general']
  if (!fn.code.trim()) return ['Write the code.', 'code']
  return null
}

const EXAMPLE = `// Passes when the service is running; the returned text is shown as the result.
const state = await device.run('systemctl is-active ' + quote(service))
log('state:', state)
return state === 'active' ? { pass: true, value: state } : { pass: false, message: service + ' is ' + state }`

export default function CustomActionDialog(props: {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** Omit to add a new one. */
  fn?: JsFunction
  /** For a new one: the name typed so far, and a way back to a step-based action. */
  initialName?: string
  onSwitchType?(name: string): void
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, statuses, onSave, onClose, onSwitchType } = props
  const [original, setOriginal] = useState(props.fn)
  const [initial, setInitial] = useState<JsFunction>(() => original ?? { id: newId(), name: props.initialName ?? '', code: '' })
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('general')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const params = draft.params ?? []

  const update = (patch: Partial<JsFunction>): void => {
    setDraft((f) => ({ ...f, ...patch }))
    setError('')
  }
  const close = (): void => {
    if (!dirty || confirm('Discard your changes?')) onClose()
  }

  /** With `kept`, the dialog stays open showing that saved custom action. */
  const commit = async (next: AppConfig, kept?: JsFunction): Promise<void> => {
    setSaving(true)
    try {
      await onSave(next)
      if (!kept) return onClose()
      setOriginal(kept)
      setInitial(kept)
      setDraft(kept)
      setSaving(false)
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  const save = (keepOpen = false): void => {
    if (saving || (original && !dirty)) return
    const problem = validate(draft, config)
    if (problem) {
      setError(problem[0])
      setTab(problem[1])
      return
    }
    const p = draft.params?.map((x) => ({ ...x, name: x.name.trim() }))
    const next = { ...draft, name: draft.name.trim(), description: draft.description?.trim() || undefined, params: p?.length ? p : undefined }
    const functions = original ? config.functions.map((f) => (f.id === original.id ? next : f)) : [...config.functions, next]
    void commit({ ...config, functions }, keepOpen ? next : undefined)
  }

  const remove = (): void => {
    if (!original) return
    const usedBy = customUsedBy(original.id, config)
    const question =
      usedBy.length > 0
        ? `"${original.name}" is used by ${usedBy.join(', ')}. Remove it from there too? Checks that only call it are removed.`
        : `Remove "${original.name}"?`
    if (confirm(question)) void commit({ ...config, ...withoutFunction(config, original.id) })
  }

  const paramNames = params.map((p) => p.name.trim()).filter(Boolean)

  return (
    <Modal
      className="check-dialog function-dialog code-dialog"
      title={original ? `Edit ${original.name}` : 'Add an action'}
      onClose={close}
      onSave={() => save(true)}
      head={<DialogTabs value={tab} onChange={setTab} tabs={original ? [...TABS, ['history', 'History']] : TABS} />}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          {original && (
            <button className="danger" disabled={saving} onClick={remove}>
              Remove action
            </button>
          )}
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={() => save()}>
            {saving ? 'Saving…' : original ? 'Save' : 'Add action'}
          </button>
        </>
      }
    >
      {/* Panels stay mounted so the editor, its undo history and test results survive a tab switch. */}
      <div className="tab-panel" hidden={tab !== 'general'}>
          <div className="form-grid wide">
          <label>Name</label>
          <input
            ref={nameRef}
            className="check-title"
            placeholder={ph('e.g. Service is running')}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
          />
          {onSwitchType && !original && (
            <TypeSelect
              value="custom"
              onChange={() => {
                if (!draft.code.trim() || confirm('Discard the code?')) onSwitchType(draft.name)
              }}
            />
          )}
          {original && (
            <>
              <label>Type</label>
              <span className="row">
                <span className="badge function-badge">Custom action</span>
                <span className="muted small">JavaScript</span>
              </span>
            </>
          )}
          <label>Description</label>
          <input
            placeholder={ph('optional; shown where it is used', 'optional')}
            value={draft.description ?? ''}
            onChange={(e) => update({ description: e.target.value || undefined })}
          />
          <label>Common</label>
          <label className="inline">
            <input
              type="checkbox"
              checked={!!draft.common}
              onChange={(e) => update({ common: e.target.checked || undefined })}
            />
            <Hint>
              <span className="muted small">show on every device, even without a program</span>
            </Hint>
          </label>
          <label>Time limit</label>
          <div className="row">
            <input
              className="narrow"
              type="number"
              min={1}
              placeholder={String(FUNCTION_TIMEOUT_SEC)}
              value={draft.timeoutSec ?? ''}
              onChange={(e) => update({ timeoutSec: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
            <span className="muted">seconds</span>
            <Hint>
              <span className="muted small">from its button or as a step; a check always allows {FUNCTION_TIMEOUT_SEC}s</span>
            </Hint>
          </div>
        </div>

        <ParamsEditor
          params={params}
          onChange={(p) => update({ params: p })}
          labelHeader="Label where it is asked"
          usage="Use in the code as"
          token={(name) => name}
          hint={
            <p className="muted small">
              Asked for when its button is pressed; a check or an action step that uses it gives the values instead (empty
              = the default). In the code a parameter is a variable holding that text: <code>Number(count)</code> turns it
              into a number. In an action step the value can contain that action's own <code>{'{param}'}</code>.
            </p>
          }
        />

      </div>

      <div className="tab-panel code-tab" hidden={tab !== 'code'}>
        <JsCodeFrame
          params={paramNames}
          height="fill"
          value={draft.code}
          placeholder={ph(EXAMPLE, '')}
          onChange={(code) => update({ code })}
        />
      </div>

      <div className="tab-panel" hidden={tab !== 'test'}>
        <TryIt online={config.devices.filter((d) => statuses[d.id]?.state === 'online')} fn={draft} />
      </div>

      {original && tab === 'history' && <UsageHistoryView kind="action" id={original.id} config={config} />}
    </Modal>
  )
}

/** A JavaScript editor framed as the function it becomes, with a ? button for what the code can use. */
export function JsCodeFrame(props: {
  params: string[]
  value: string
  onChange(code: string): void
  placeholder?: string
  height?: number | 'fill'
  /** A custom check: the help explains true / false instead of values. */
  check?: boolean
}): React.JSX.Element {
  const [help, setHelp] = useState(false)
  return (
    <div className="code-frame">
      <div className="row code-head">
        <span className="code-line muted mono">{`async function (${props.params.join(', ')}) {`}</span>
        <div className="spacer" />
        <button className="icon-button" title="What the code can use" aria-label="Help" onClick={() => setHelp(true)}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="6.5" />
            <path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.75c-.5.22-.8.6-.8 1.15v.4" strokeLinecap="round" />
            <circle cx="8" cy="11.6" r=".4" fill="currentColor" />
          </svg>
        </button>
      </div>
      <CodeEditor
        language="javascript"
        height={props.height}
        params={props.params}
        value={props.value}
        placeholder={props.placeholder}
        onChange={props.onChange}
      />
      <div className="code-line muted mono">{'}'}</div>
      {help && <ReferenceDialog check={props.check} onClose={() => setHelp(false)} />}
    </div>
  )
}

/** Chooses, for a new action, between steps and JavaScript. Goes inside a `.form-grid`. */
export function TypeSelect(props: { value: 'steps' | 'custom'; onChange(value: 'steps' | 'custom'): void }): React.JSX.Element {
  return (
    <>
      <label>Type</label>
      <div className="row">
        <select value={props.value} onChange={(e) => props.onChange(e.target.value as 'steps' | 'custom')}>
          <option value="steps">Steps (upload, run command, download, …)</option>
          <option value="custom">Custom action (JavaScript)</option>
        </select>
        <Hint>
          <span className="muted small">
            {props.value === 'steps' ? 'a list of ready-made steps' : 'your own code, for anything the steps cannot do'}
          </span>
        </Hint>
      </div>
    </>
  )
}

const REFERENCE: [string, string][] = [
  ['await device.run(cmd, { sudo, timeout })', 'Runs a shell command and returns its output (trimmed). Throws if the exit code is not 0.'],
  ['await device.exec(cmd, { sudo, timeout })', 'Runs a command and returns { code, stdout, stderr } without throwing.'],
  ['await device.readFile(path, { sudo })', 'The text of a file on the device.'],
  ['await device.writeFile(path, text, { sudo })', 'Writes text to a file on the device (up to 64 KiB).'],
  ['await device.exists(path, { sudo })', 'true if the file or folder exists.'],
  ['device.name, device.host, device.user', 'Which device it is running on.'],
  ['quote(text)', "Puts text in single quotes for a shell command: 'device.run(\"ls \" + quote(dir))'."],
  ['log(...values)', 'Adds a line to the output (also console.log).'],
  ['await sleep(ms)', 'Waits.'],
  ['args', 'All parameters as an object.']
]

function ReferenceDialog({ onClose, check }: { onClose(): void; check?: boolean }): React.JSX.Element {
  return (
    <Modal
      className="compact reference-dialog"
      title="What the code can use"
      onClose={onClose}
      foot={
        <>
          <div className="spacer" />
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <p className="muted small">
        It runs on this PC and works with the device through <code>device</code> (Ctrl+Space in the editor lists what it
        can do).
        {!check && (
          <>
            {' '}
            Parameters are variables holding text: <code>Number(count)</code> turns one into a number.
          </>
        )}
      </p>
      <table className="table fn-reference">
        <tbody>
          {REFERENCE.filter(([what]) => !check || what !== 'args').map(([what, why]) => (
            <tr key={what}>
              <td className="mono">{what}</td>
              <td className="muted small">{why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        <code>sudo: true</code> runs as root with the device's stored password; <code>timeout</code> is in seconds
        (default 120). <code>~/</code> in paths is the login user's home.
      </p>
      <h4 className="dialog-section">Pass or fail</h4>
      {check ? (
        <p className="muted small">
          Return <code>true</code> to pass and <code>false</code> to fail. To show a value or a reason, return{' '}
          <code>{'{ pass: true, value }'}</code> or <code>{'{ pass: false, message }'}</code>. A throw (for example{' '}
          <code>device.run</code> getting an exit code other than 0) fails with its message; returning anything else, or
          nothing, is an error.
        </p>
      ) : (
        <p className="muted small">
          It <b>fails</b> if it throws (for example because <code>device.run</code> got an exit code other than 0) or returns{' '}
          <code>false</code> or <code>{'{ pass: false, message }'}</code>; otherwise it passes. A returned text or number, or{' '}
          <code>{'{ pass: true, value }'}</code>, is shown as the result. Use it as a program button, as a step of another
          action, or as a check (<b>Custom action</b> on the Checks page).
        </p>
      )}
    </Modal>
  )
}

/** Runs the unsaved code once on an online device; `strict` judges it as a custom check. */
export function TryIt(props: { online: DeviceConfig[]; fn: JsFunction; strict?: boolean }): React.JSX.Element {
  const { online, fn, strict } = props
  const [deviceId, setDeviceId] = useState('')
  const [args, setArgs] = useState<Record<string, string>>({})
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<FunctionTestResult | null>(null)
  const chosen = online.some((d) => d.id === deviceId) ? deviceId : online[0]?.id

  const run = async (): Promise<void> => {
    if (!chosen) return
    setRunning(true)
    setResult(null)
    try {
      setResult(await api.testFunction(chosen, fn, args, strict))
    } catch (err) {
      setResult({ verdict: 'error', message: errorText(err), logs: '', durationMs: 0 })
    } finally {
      setRunning(false)
    }
  }

  return (
    <>
      <div className="form-grid wide">
        <label>Device</label>
        <div className="row">
          <select value={chosen ?? ''} disabled={online.length === 0} onChange={(e) => setDeviceId(e.target.value)}>
            {online.length === 0 && <option value="">no device online</option>}
            {online.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button className="primary" disabled={!chosen || running || !fn.code.trim()} onClick={() => void run()}>
            {running ? 'Running…' : 'Run'}
          </button>
          <Hint>
            <span className="muted small">runs the code as it is now, without saving</span>
          </Hint>
        </div>
        <FunctionArgs functions={[fn]} functionId={fn.id} args={args} onChange={(p) => setArgs(p.args)} hideSelect />
      </div>
      {result && (
        <div className={`panel fn-result ${result.verdict}`}>
          <div className="log-title">
            <span className={`badge ${result.verdict === 'pass' ? 'online' : 'error'}`}>
              {result.verdict === 'pass' ? 'Pass' : result.verdict === 'fail' ? 'Fail' : 'Error'}
            </span>
            {result.message && <span>{result.message}</span>}
            <span className="muted small">{(result.durationMs / 1000).toFixed(1)}s</span>
          </div>
          {result.value !== undefined && (
            <>
              <div className="muted small">Returned</div>
              <pre className="output">{result.value}</pre>
            </>
          )}
          {result.logs && (
            <>
              <div className="muted small">Log</div>
              <pre className="output">{result.logs}</pre>
            </>
          )}
        </div>
      )}
    </>
  )
}
