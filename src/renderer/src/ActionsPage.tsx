import { useEffect, useRef, useState } from 'react'
import {
  ACTION_LABEL,
  DEFAULT_COMMAND_TIMEOUT_SEC,
  actionUsers,
  coreActionLabel,
  indexActions,
  reachesAction,
  withoutAction,
  type ActionIndex
} from '../../shared/actionTree'
import { indexChecks, newId, type Catalog, type CheckIndex } from '../../shared/checkTree'
import type { Action, ActionStep, AppConfig, CoreAction, CoreActionType } from '../../shared/types'
import { api } from './api'
import { describe, MoveButtons, swap, type Move } from './ChecksPage'
import Modal from './Modal'
import { Hint, usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
}

const isAbsoluteWindowsPath = (p: string): boolean => /^([a-zA-Z]:[\\/]|\\\\)/.test(p.trim())

function newCoreAction(type: CoreActionType): CoreAction {
  const base = { kind: 'do' as const, id: newId(), name: '', type }
  return type === 'command' ? { ...base, command: '' } : { ...base, localPath: '', remotePath: '' }
}

function stepProblem(s: ActionStep, label: string): string | null {
  if (s.kind !== 'do') return null
  if (s.type === 'command') return s.command?.trim() ? null : `${label}: enter the command.`
  const local = s.localPath?.trim() ?? ''
  const remote = s.remotePath?.trim() ?? ''
  if (s.type === 'upload') {
    if (!local) return `${label}: choose a file or folder on this PC.`
    if (!remote) return `${label}: enter the folder on the device to copy it into.`
  } else {
    if (!remote) return `${label}: enter the file or folder on the device.`
    if (!local) return `${label}: choose the folder on this PC to save it in.`
  }
  if (!isAbsoluteWindowsPath(local)) return `${label}: use a full path on this PC, such as C:\\Builds.`
  return null
}

function validate(action: Action, others: Action[]): string | null {
  const name = action.name.trim()
  if (!name) return 'Enter a name.'
  if (others.some((a) => a.name.trim().toLowerCase() === name.toLowerCase())) return `Another action is called "${name}".`
  if (action.steps.length === 0) return 'Add at least one step.'
  for (const [i, s] of action.steps.entries()) {
    const problem = stepProblem(s, `Step ${i + 1}`)
    if (problem) return problem
  }
  return null
}

function stepLabel(s: ActionStep, checks: CheckIndex, actions: ActionIndex): string {
  if (s.kind === 'do') return coreActionLabel(s)
  if (s.kind === 'check') return `Check ${checks.get(s.checkId)?.name ?? '(deleted)'}`
  return `Run ${actions.get(s.actionId)?.name ?? '(deleted)'}`
}

function describeAction(action: Action, catalog: Catalog): string {
  if (action.steps.length === 0) return 'No steps'
  const checks = indexChecks(catalog.checks)
  const actions = indexActions(catalog.actions)
  return `${action.steps.length} step(s): ${action.steps.map((s) => stepLabel(s, checks, actions)).join(' → ')}`
}

function usedByText(id: string, catalog: Catalog): string[] {
  const users = actionUsers(id, catalog)
  return [...users.programs.map((p) => `program ${p.name}`), ...users.actions.map((a) => a.name)]
}

export default function ActionsPage({ config, onSave }: Props): React.JSX.Element {
  const [dialog, setDialog] = useState<{ action?: Action } | null>(null)

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Actions</h2>
      </div>

      <Hint>
        <p className="muted small">
          An action runs its steps in order: <b>upload</b> files from this PC, <b>run a command</b> on the Jetson,{' '}
          <b>download</b> files to this PC, run an existing <b>check</b>, or run another <b>action</b>. The first step
          that fails stops the action and shows why. Add actions to a program on the Programs page; they appear as
          buttons on the screen of each device with that program. Double-click an action to edit it.
        </p>
      </Hint>

      {config.actions.length === 0 && <div className="panel muted">No actions yet.</div>}

      <div className="item-list">
        {config.actions.map((action) => {
          const usedBy = usedByText(action.id, config)
          const summary = describeAction(action, config)
          return (
            <div
              key={action.id}
              className="panel item-row action-row"
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ action })}
            >
              <span className="badge action-badge">Action</span>
              <b className="item-name">{action.name}</b>
              <span className="muted small item-summary" title={summary}>
                {summary}
              </span>
              <span className="muted small used-by" title={usedBy.join(', ')}>
                {usedBy.length > 0 ? `Used by ${usedBy.join(', ')}` : 'Not used yet'}
              </span>
            </div>
          )
        })}
      </div>

      {dialog && <ActionDialog config={config} action={dialog.action} onSave={onSave} onClose={() => setDialog(null)} />}

      <button className="fab" title="Add an action" aria-label="Add an action" onClick={() => setDialog({})}>
        +
      </button>
    </div>
  )
}

function ActionDialog(props: {
  config: AppConfig
  /** Omit to add a new action. */
  action?: Action
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, onSave, onClose } = props
  const [original] = useState(props.action)
  const [initial] = useState<Action>(() => original ?? { id: newId(), name: '', steps: [] })
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const others = config.actions.filter((a) => a.id !== draft.id)
  const checkIndex = indexChecks(config.checks)
  const actionIndex = indexActions([...others, draft])
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)

  const update = (patch: Partial<Action>): void => {
    setDraft((a) => ({ ...a, ...patch }))
    setError('')
  }
  const setSteps = (steps: ActionStep[]): void => update({ steps })
  const close = (): void => {
    if (!dirty || confirm('Discard your changes?')) onClose()
  }

  const commit = async (next: AppConfig): Promise<void> => {
    setSaving(true)
    try {
      await onSave(next)
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  const save = (): void => {
    const problem = validate(draft, others)
    if (problem) return setError(problem)
    const next = { ...draft, name: draft.name.trim() }
    const actions = original ? config.actions.map((a) => (a.id === original.id ? next : a)) : [...config.actions, next]
    void commit({ ...config, actions })
  }

  const remove = (): void => {
    if (!original) return
    const usedBy = usedByText(original.id, config)
    const question =
      usedBy.length > 0
        ? `"${original.name}" is used by ${usedBy.join(', ')}. Remove it from there too?`
        : `Remove "${original.name}"?`
    if (confirm(question)) void commit({ ...config, ...withoutAction(config, original.id) })
  }

  return (
    <Modal
      className="check-dialog"
      title={original ? `Edit ${original.name}` : 'Add an action'}
      onClose={close}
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
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={save}>
            {saving ? 'Saving…' : original ? 'Save' : 'Add action'}
          </button>
        </>
      }
    >
      <div className="form-grid wide">
        <label>Name</label>
        <input
          ref={nameRef}
          className="check-title"
          placeholder={ph('e.g. Deploy model')}
          value={draft.name}
          onChange={(e) => update({ name: e.target.value })}
        />
        <label>Ask first</label>
        <label className="inline">
          <input
            type="checkbox"
            checked={!!draft.confirm}
            onChange={(e) => update({ confirm: e.target.checked || undefined })}
          />
          <Hint>
            <span className="muted small">confirm before running it on a device</span>
          </Hint>
        </label>
      </div>

      <div className="group-children">
        {draft.steps.length === 0 && <div className="muted small">{ph('No steps yet. Use + Add step below.', 'No steps')}</div>}
        {draft.steps.map((step, i) => {
          const move = {
            first: i === 0,
            last: i === draft.steps.length - 1,
            onMove: (d: -1 | 1) => setSteps(swap(draft.steps, step.id, d))
          }
          const remove = (): void => setSteps(draft.steps.filter((s) => s.id !== step.id))
          const change = (patch: Partial<CoreAction>): void =>
            setSteps(draft.steps.map((s) => (s.id === step.id && s.kind === 'do' ? { ...s, ...patch } : s)))
          if (step.kind === 'do')
            return <CoreActionEditor key={step.id} index={i} step={step} move={move} onRemove={remove} onChange={change} />
          const check = step.kind === 'check' ? checkIndex.get(step.checkId) : undefined
          const called = step.kind === 'call' ? actionIndex.get(step.actionId) : undefined
          const summary = check ? describe(check, checkIndex) : called ? describeAction(called, config) : ''
          return (
            <section key={step.id} className="panel ref-row">
              <div className="check-editor-head">
                <span className="step-number">{i + 1}</span>
                <span className={`badge ${step.kind === 'check' ? 'group-badge' : 'action-badge'}`}>
                  {step.kind === 'check' ? 'Check' : 'Action'}
                </span>
                <b>{check?.name ?? called?.name ?? '(deleted)'}</b>
                <span className="muted small ref-summary" title={summary}>
                  {summary}
                </span>
                <div className="spacer" />
                <MoveButtons {...move} />
                <button className="danger" onClick={remove}>
                  Remove
                </button>
              </div>
            </section>
          )
        })}
        <AddStepMenu
          action={draft}
          config={config}
          actionIndex={actionIndex}
          others={others}
          onAdd={(step) => setSteps([...draft.steps, step])}
        />
      </div>
    </Modal>
  )
}

function AddStepMenu(props: {
  action: Action
  config: AppConfig
  actionIndex: ActionIndex
  others: Action[]
  onAdd(step: ActionStep): void
}): React.JSX.Element {
  const { action, config, actionIndex, others, onAdd } = props
  const [menu, setMenu] = useState<'closed' | 'main' | 'check' | 'action'>('closed')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (menu === 'closed') return
    const close = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setMenu('closed')
    }
    document.addEventListener('mousedown', close, true)
    return () => document.removeEventListener('mousedown', close, true)
  }, [menu])

  // Calling an action that already calls this one would make a loop.
  const callable = others.filter((a) => !reachesAction(a.id, action.id, actionIndex))
  const add = (step: ActionStep): void => {
    onAdd(step)
    setMenu('closed')
  }

  return (
    <div className="add-menu" ref={box}>
      <button onClick={() => setMenu((m) => (m === 'closed' ? 'main' : 'closed'))}>+ Add step ▾</button>
      {menu === 'main' && (
        <div className="menu">
          {(['upload', 'command', 'download'] as const).map((t) => (
            <button key={t} onClick={() => add(newCoreAction(t))}>
              {ACTION_LABEL[t]} <span className="muted small">core</span>
            </button>
          ))}
          <button onClick={() => setMenu('check')}>Existing check ▸</button>
          <button onClick={() => setMenu('action')}>Existing action ▸</button>
        </div>
      )}
      {menu !== 'closed' && menu !== 'main' && (
        <div className="menu">
          <button className="muted small" onClick={() => setMenu('main')}>
            ◂ Back
          </button>
          {menu === 'check' &&
            (config.checks.length === 0 ? (
              <div className="muted small menu-note">Define checks on the Checks page first.</div>
            ) : (
              config.checks.map((c) => (
                <button key={c.id} onClick={() => add({ kind: 'check', id: newId(), checkId: c.id })}>
                  {c.name}
                </button>
              ))
            ))}
          {menu === 'action' &&
            (callable.length === 0 ? (
              <div className="muted small menu-note">No other actions can be added here.</div>
            ) : (
              callable.map((a) => (
                <button key={a.id} onClick={() => add({ kind: 'call', id: newId(), actionId: a.id })}>
                  {a.name} <span className="muted small">{a.steps.length} step(s)</span>
                </button>
              ))
            ))}
        </div>
      )}
    </div>
  )
}

function CoreActionEditor(props: {
  index: number
  step: CoreAction
  move: Move
  onRemove(): void
  onChange(patch: Partial<CoreAction>): void
}): React.JSX.Element {
  const { index, step: s, move, onRemove, onChange } = props
  const ph = usePlaceholder()

  const pick = async (mode: 'file' | 'folder'): Promise<void> => {
    const p = await api.pickLocalPath(mode)
    if (p) onChange({ localPath: p })
  }

  const localField = (
    <div className="row">
      <input
        className="mono grow-input"
        placeholder={ph(s.type === 'upload' ? 'C:\\Builds\\model.onnx' : 'C:\\Logs\\{device}')}
        value={s.localPath ?? ''}
        onChange={(e) => onChange({ localPath: e.target.value })}
      />
      {s.type === 'upload' && <button onClick={() => void pick('file')}>File…</button>}
      <button onClick={() => void pick('folder')}>Folder…</button>
    </div>
  )
  const remoteField = (
    <input
      className="mono"
      placeholder={ph(s.type === 'upload' ? '/opt/app/models' : '/var/log/app')}
      value={s.remotePath ?? ''}
      onChange={(e) => onChange({ remotePath: e.target.value })}
    />
  )

  return (
    <section className="panel check-editor">
      <div className="check-editor-head">
        <span className="step-number">{index + 1}</span>
        <span className="badge action-badge">{ACTION_LABEL[s.type]}</span>
        <input
          className="check-title"
          placeholder={ph('Name (optional)')}
          value={s.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <div className="spacer" />
        <MoveButtons {...move} />
        <button className="danger" onClick={onRemove}>
          Remove
        </button>
      </div>

      <div className="form-grid wide">
        {s.type === 'command' && (
          <>
            <label>Command</label>
            <textarea
              className="mono step-command"
              rows={3}
              placeholder={ph('e.g. cd /opt/app && ./install.sh')}
              value={s.command ?? ''}
              onChange={(e) => onChange({ command: e.target.value })}
            />
            <label>Time limit</label>
            <div className="row">
              <input
                className="narrow"
                type="number"
                min={1}
                placeholder={String(DEFAULT_COMMAND_TIMEOUT_SEC)}
                value={s.timeoutSec ?? ''}
                onChange={(e) => onChange({ timeoutSec: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
              <span className="muted">seconds</span>
            </div>
          </>
        )}
        {s.type === 'upload' && (
          <>
            <label>From this PC</label>
            {localField}
            <label>Into folder on device</label>
            {remoteField}
          </>
        )}
        {s.type === 'download' && (
          <>
            <label>From device</label>
            {remoteField}
            <label>Into folder on PC</label>
            {localField}
            <Hint>
              <span />
              <span className="muted small">
                {'{device}'} becomes the device name and {'{date}'} the date and time, so downloads from different
                devices don't overwrite each other.
              </span>
            </Hint>
          </>
        )}
        <label>Run as root</label>
        <label className="inline">
          <input type="checkbox" checked={!!s.sudo} onChange={(e) => onChange({ sudo: e.target.checked || undefined })} />
          <Hint>
            <span className="muted small">
              {s.type === 'command'
                ? "use sudo with the device's stored password"
                : "copy as root through a temporary folder, for places the login user can't write or read"}
            </span>
          </Hint>
        </label>
      </div>
      {s.type === 'command' && (
        <Hint>
          <p className="muted small">The step fails if the command exits with a code other than 0.</p>
        </Hint>
      )}
    </section>
  )
}
