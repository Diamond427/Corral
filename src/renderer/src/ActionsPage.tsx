import { useEffect, useRef, useState } from 'react'
import {
  ACTION_LABEL,
  DEFAULT_COMMAND_TIMEOUT_SEC,
  actionUsers,
  coreActionLabel,
  functionStepLabel,
  indexActions,
  paramProblem,
  reachesAction,
  withoutAction,
  type ActionIndex
} from '../../shared/actionTree'
import { indexChecks, newId, type Catalog, type CheckIndex } from '../../shared/checkTree'
import { FUNCTION_TIMEOUT_SEC, callText, missingArg } from '../../shared/functionTree'
import type {
  Action,
  ActionStep,
  AppConfig,
  CoreAction,
  CoreActionType,
  DeviceStatus,
  FunctionStep,
  JsFunction
} from '../../shared/types'
import { api } from './api'
import { describe, MoveButtons, swap, type Move } from './ChecksPage'
import CodeEditor from './CodeEditor'
import CustomActionDialog, { TypeSelect, customUsedBy, nameTaken } from './CustomActionDialog'
import Fab from './Fab'
import FunctionArgs from './FunctionArgs'
import Modal from './Modal'
import ParamsEditor from './ParamsEditor'
import { ActionTest } from './TestPanels'
import UsageHistoryView, { DialogTabs } from './UsageHistory'
import { Hint, usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
}

const isAbsoluteWindowsPath = (p: string): boolean => /^([a-zA-Z]:[\\/]|\\\\)/.test(p.trim())

function newCoreAction(type: CoreActionType): CoreAction {
  const base = { kind: 'do' as const, id: newId(), name: '', type }
  return type === 'command' ? { ...base, command: '' } : { ...base, localPath: '', remotePath: '' }
}

function stepProblem(s: ActionStep, label: string, functions: JsFunction[]): string | null {
  if (s.kind === 'fn') {
    const fn = functions.find((f) => f.id === s.functionId)
    if (!fn) return `${label}: choose a custom action.`
    const missing = missingArg(fn, s.args)
    return missing ? `${label}: enter ${missing}.` : null
  }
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
  // A path that starts with a parameter is only known when the action runs.
  if (!isAbsoluteWindowsPath(local) && !local.startsWith('{'))
    return `${label}: use a full path on this PC, such as C:\\Builds.`
  return null
}

function validate(action: Action, config: AppConfig): string | null {
  const { functions } = config
  const name = action.name.trim()
  if (!name) return 'Enter a name.'
  if (nameTaken(name, action.id, config)) return `Another action is called "${name}".`
  const paramIssue = paramProblem(action.params ?? [])
  if (paramIssue) return paramIssue
  if (action.steps.length === 0) return 'Add at least one step.'
  for (const [i, s] of action.steps.entries()) {
    const problem = stepProblem(s, `Step ${i + 1}`, functions)
    if (problem) return problem
  }
  return null
}

function stepLabel(s: ActionStep, checks: CheckIndex, actions: ActionIndex, functions: JsFunction[]): string {
  if (s.kind === 'do') return coreActionLabel(s)
  if (s.kind === 'fn') return functionStepLabel(s, functions)
  if (s.kind === 'check') return `Check ${checks.get(s.checkId)?.name ?? '(deleted)'}`
  return `Run ${actions.get(s.actionId)?.name ?? '(deleted)'}`
}

function describeAction(action: Action, catalog: Catalog): string {
  if (action.steps.length === 0) return 'No steps'
  const checks = indexChecks(catalog.checks)
  const actions = indexActions(catalog.actions)
  const asks = action.params?.length ? `asks for ${action.params.map((p) => `{${p.name}}`).join(', ')} · ` : ''
  const labels = action.steps.map((s) => stepLabel(s, checks, actions, catalog.functions))
  return `${asks}${action.steps.length} step(s): ${labels.join(' → ')}`
}

function usedByText(id: string, catalog: Catalog): string[] {
  const users = actionUsers(id, catalog)
  return [
    ...users.programs.map((p) => `program ${p.name}`),
    ...users.actions.map((a) => a.name),
    ...users.fixes.map((c) => `the fix of check ${c.name}`)
  ]
}

type DialogState =
  { kind: 'steps'; action?: Action; name?: string } | { kind: 'custom'; fn?: JsFunction; name?: string }

export default function ActionsPage({ config, statuses, onSave }: Props): React.JSX.Element {
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const close = (): void => setDialog(null)

  const dialogs = (
    <>
      {dialog?.kind === 'steps' && (
        <ActionDialog
          key={`steps-${dialog.action?.id ?? 'new'}`}
          config={config}
          statuses={statuses}
          action={dialog.action}
          initialName={dialog.name}
          onSwitchType={dialog.action ? undefined : (name) => setDialog({ kind: 'custom', name })}
          onSave={onSave}
          onClose={close}
        />
      )}
      {dialog?.kind === 'custom' && (
        <CustomActionDialog
          key={`custom-${dialog.fn?.id ?? 'new'}`}
          config={config}
          statuses={statuses}
          fn={dialog.fn}
          initialName={dialog.name}
          onSwitchType={dialog.fn ? undefined : (name) => setDialog({ kind: 'steps', name })}
          onSave={onSave}
          onClose={close}
        />
      )}
    </>
  )

  if (config.actions.length + config.functions.length === 0) {
    return (
      <div className="empty">
        <h2>No actions yet</h2>
        <Hint>
          <p>Press the + button to add your first action.</p>
        </Hint>
        {dialogs}
        <Fab label="Add an action" onClick={() => setDialog({ kind: 'steps' })} />
      </div>
    )
  }

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Actions</h2>
      </div>

      <Hint>
        <p className="muted small">
          An action runs its steps in order: <b>upload</b> files from this PC, <b>run a command</b> on the device,{' '}
          <b>download</b> files to this PC, run a <b>custom action</b>, an existing <b>check</b>, or another{' '}
          <b>action</b>. The first step that fails stops the action and shows why. A <b>custom action</b> is your own
          JavaScript for anything the steps can't do; it can also be used as a check. Add actions to a program on the
          Programs page; they appear as buttons on the screen of each device with that program. Double-click an action
          to edit it.
        </p>
      </Hint>

      <div className="item-list">
        {config.actions.map((action) => {
          const usedBy = usedByText(action.id, config)
          const summary = describeAction(action, config)
          return (
            <div
              key={action.id}
              className="panel item-row action-row"
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ kind: 'steps', action })}
            >
              <span className="badge action-badge">Action</span>
              {action.common && <span className="badge common-badge">Common</span>}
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
        {config.functions.map((fn) => {
          const usedBy = customUsedBy(fn.id, config)
          const asks = fn.params?.length ? `asks for ${fn.params.map((p) => p.name).join(', ')} · ` : ''
          const summary = `${asks}JavaScript${fn.description ? ` · ${fn.description}` : ''}`
          return (
            <div
              key={fn.id}
              className="panel item-row action-row"
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ kind: 'custom', fn })}
            >
              <span className="badge function-badge">Custom action</span>
              {fn.common && <span className="badge common-badge">Common</span>}
              <b className="item-name">{fn.name}</b>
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

      {dialogs}

      <Fab label="Add an action" onClick={() => setDialog({ kind: 'steps' })} />
    </div>
  )
}

export function ActionDialog(props: {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** Omit to add a new action. */
  action?: Action
  initialName?: string
  onSwitchType?(name: string): void
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, statuses, onSave, onClose, onSwitchType } = props
  const [original, setOriginal] = useState(props.action)
  const [initial, setInitial] = useState<Action>(
    () => original ?? { id: newId(), name: props.initialName ?? '', steps: [] }
  )
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'edit' | 'test' | 'history'>('edit')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const others = config.actions.filter((a) => a.id !== draft.id)
  const checkIndex = indexChecks(config.checks)
  const actionIndex = indexActions([...others, draft])
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const onlineDevices = config.devices.filter((d) => statuses[d.id]?.state === 'online')
  // The name doesn't matter for a test run.
  const testProblem = validate({ ...draft, name: draft.id }, config)
  const tabs: ['edit' | 'test' | 'history', string][] = [
    ['edit', 'Edit'],
    ['test', 'Test'],
    ...(original ? ([['history', 'History']] as ['history', string][]) : [])
  ]

  const update = (patch: Partial<Action>): void => {
    setDraft((a) => ({ ...a, ...patch }))
    setError('')
  }
  const setSteps = (steps: ActionStep[]): void => update({ steps })
  const close = (): void => {
    if (!dirty || confirm('Discard your changes?')) onClose()
  }

  /** With `kept`, the dialog stays open showing that saved action. */
  const commit = async (next: AppConfig, kept?: Action): Promise<void> => {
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
      setTab('edit')
      return setError(problem)
    }
    const params = draft.params?.map((p) => ({ ...p, name: p.name.trim() }))
    const next = { ...draft, name: draft.name.trim(), params: params?.length ? params : undefined }
    const actions = original ? config.actions.map((a) => (a.id === original.id ? next : a)) : [...config.actions, next]
    void commit({ ...config, actions }, keepOpen ? next : undefined)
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
      onSave={() => save(true)}
      head={<DialogTabs value={tab} onChange={setTab} tabs={tabs} />}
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
      {tab === 'history' && original && <UsageHistoryView kind="action" id={original.id} config={config} />}
      <div className="tab-panel" hidden={tab !== 'test'}>
        <ActionTest action={draft} config={config} online={onlineDevices} problem={testProblem} />
      </div>
      {/* Stays mounted behind the other tabs so the command editors keep their undo history. */}
      <div className="tab-panel" hidden={tab !== 'edit'}>
        <div className="form-grid wide">
          <label>Name</label>
          <input
            ref={nameRef}
            className="check-title"
            placeholder={ph('e.g. Deploy model')}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
          />
          {onSwitchType && !original && (
            <TypeSelect
              value="steps"
              onChange={() => {
                const keepsOnlyName = JSON.stringify({ ...draft, name: initial.name }) === JSON.stringify(initial)
                if (keepsOnlyName || confirm('Discard the steps and parameters?')) onSwitchType(draft.name)
              }}
            />
          )}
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
        </div>

        <ParamsEditor
          params={draft.params ?? []}
          onChange={(params) => update({ params })}
          labelHeader="Label in the run dialog"
          usage="Use in steps as"
          token={(name) => `{${name}}`}
          hint={
            <p className="muted small">
              Asked for each time the action runs. Write <code>{'{name}'}</code> in a command, an upload or download
              path (for example <code>{'C:\\Builds\\{file}'}</code> or <code>{'/opt/app/{file}'}</code>) or a custom
              action's value and it is replaced with the value entered. In commands the value is inserted as typed, so
              put quotes around it if it can contain spaces: <code>{'cp "{file}" /tmp'}</code>.{' '}
              <code>{'{device}'}</code> and <code>{'{date}'}</code> already work in paths on this PC.
            </p>
          }
        />
        <h4 className="dialog-section">Steps</h4>

        <div className="group-children">
          {draft.steps.length === 0 && (
            <div className="muted small">{ph('No steps yet. Use + Add step below.', 'No steps')}</div>
          )}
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
              return (
                <CoreActionEditor key={step.id} index={i} step={step} move={move} onRemove={remove} onChange={change} />
              )
            if (step.kind === 'fn')
              return (
                <FunctionStepEditor
                  key={step.id}
                  index={i}
                  step={step}
                  functions={config.functions}
                  move={move}
                  onRemove={remove}
                  onChange={(patch) =>
                    setSteps(draft.steps.map((s) => (s.id === step.id && s.kind === 'fn' ? { ...s, ...patch } : s)))
                  }
                />
              )
            const check = step.kind === 'check' ? checkIndex.get(step.checkId) : undefined
            const called = step.kind === 'call' ? actionIndex.get(step.actionId) : undefined
            const summary = check
              ? describe(check, checkIndex, config.functions)
              : called
                ? describeAction(called, config)
                : ''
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
  const [menu, setMenu] = useState<'closed' | 'main' | 'check' | 'action' | 'function'>('closed')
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
          <button onClick={() => setMenu('function')}>Custom action ▸</button>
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
          {menu === 'function' &&
            (config.functions.length === 0 ? (
              <div className="muted small menu-note">
                No custom actions yet. Add one with the + button, type Custom action.
              </div>
            ) : (
              config.functions.map((f) => (
                <button
                  key={f.id}
                  onClick={() => add({ kind: 'fn', id: newId(), name: '', functionId: f.id, args: {} })}
                >
                  {f.name} <span className="muted small">custom</span>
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

function FunctionStepEditor(props: {
  index: number
  step: FunctionStep
  functions: JsFunction[]
  move: Move
  onRemove(): void
  onChange(patch: Partial<FunctionStep>): void
}): React.JSX.Element {
  const { index, step: s, functions, move, onRemove, onChange } = props
  const ph = usePlaceholder()
  const fn = functions.find((f) => f.id === s.functionId)
  return (
    <section className="panel check-editor">
      <div className="check-editor-head">
        <span className="step-number">{index + 1}</span>
        <span className="badge function-badge">Custom action</span>
        <input
          className="check-title"
          placeholder={ph(`Name (optional; default ${callText(fn, s.args)})`, 'Name (optional)')}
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
        <FunctionArgs functions={functions} functionId={s.functionId} args={s.args} paramHint onChange={onChange} />
        <label>Time limit</label>
        <div className="row">
          <input
            className="narrow"
            type="number"
            min={1}
            placeholder={String(fn?.timeoutSec ?? FUNCTION_TIMEOUT_SEC)}
            value={s.timeoutSec ?? ''}
            onChange={(e) => onChange({ timeoutSec: e.target.value === '' ? undefined : Number(e.target.value) })}
          />
          <span className="muted">seconds</span>
        </div>
      </div>
      <Hint>
        <p className="muted small">
          The step fails if the custom action throws or returns false. <code>{'{param}'}</code> of this action works in
          the values. Stop ends a running custom action at once.
        </p>
      </Hint>
    </section>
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
            <CodeEditor
              language="shell"
              height={120}
              placeholder={ph('e.g. cd /opt/app && ./install.sh')}
              value={s.command ?? ''}
              onChange={(command) => onChange({ command })}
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
          <input
            type="checkbox"
            checked={!!s.sudo}
            onChange={(e) => onChange({ sudo: e.target.checked || undefined })}
          />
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
