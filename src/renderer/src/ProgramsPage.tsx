import { useEffect, useMemo, useRef, useState } from 'react'
import { indexActions } from '../../shared/actionTree'
import { indexChecks, leaves, uniqueLeaves } from '../../shared/checkTree'
import { programActions } from '../../shared/functionTree'
import type { AppConfig, Program } from '../../shared/types'
import Fab from './Fab'
import Modal from './Modal'
import { Hint, usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
  onChecks(): void
}

export default function ProgramsPage({ config, onSave, onChecks }: Props): React.JSX.Element {
  const [dialog, setDialog] = useState<{ program?: Program } | null>(null)
  const index = useMemo(() => indexChecks(config.checks), [config.checks])
  const actions = useMemo(() => indexActions(programActions(config)), [config])

  const addDialog = dialog && (
    <ProgramDialog config={config} program={dialog.program} onSave={onSave} onClose={() => setDialog(null)} />
  )

  if (config.programs.length === 0) {
    return (
      <div className="empty">
        <h2>No programs yet</h2>
        <Hint>
          <p>Press the + button to add your first program.</p>
        </Hint>
        {addDialog}
        <Fab label="Add a program" onClick={() => setDialog({})} />
      </div>
    )
  }

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Programs</h2>
      </div>

      <Hint>
        <p className="muted small">
          A program is what you install on a device. Pick each device's program when you add it on the Devices page (or with
          Edit device… in its right-click menu). A device's screen offers its program's checks and actions. Double-click a
          program to edit it. Checks and actions are defined on the{' '}
          <button className="link" onClick={onChecks}>
            Checks
          </button>{' '}
          and Actions pages.
        </p>
      </Hint>

      <div className="item-list">
        {config.programs.map((p) => {
          const devices = config.devices.filter((d) => d.programId === p.id)
          const checks = p.checkIds.map((id) => index.get(id)?.name).filter((n): n is string => !!n)
          const acts = p.actionIds.map((id) => actions.get(id)?.name).filter((n): n is string => !!n)
          const summary =
            [checks.length > 0 && `Checks: ${checks.join(', ')}`, acts.length > 0 && `Actions: ${acts.join(', ')}`]
              .filter(Boolean)
              .join(' · ') || 'No checks or actions'
          return (
            <div
              key={p.id}
              className="panel item-row program"
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ program: p })}
            >
              <span className="badge program-badge">Program</span>
              <b className="item-name">{p.name}</b>
              <span className="muted small item-summary" title={summary}>
                {summary}
              </span>
              <span className="muted small used-by">
                {devices.length > 0 ? `On ${devices.map((d) => d.name).join(', ')}` : 'No devices'}
              </span>
            </div>
          )
        })}
      </div>

      {addDialog}

      <Fab label="Add a program" onClick={() => setDialog({})} />
    </div>
  )
}

function ProgramDialog(props: {
  config: AppConfig
  /** Omit to add a new program. */
  program?: Program
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, onSave, onClose } = props
  const [original, setOriginal] = useState(props.program)
  const [initial, setInitial] = useState<Program>(() => original ?? { id: crypto.randomUUID(), name: '', checkIds: [], actionIds: [] })
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const index = indexChecks(config.checks)
  const actions = indexActions(programActions(config))
  const custom = new Set(config.functions.map((f) => f.id))
  const devices = config.devices.filter((d) => original && d.programId === original.id)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)

  const update = (patch: Partial<Program>): void => {
    setDraft((p) => ({ ...p, ...patch }))
    setError('')
  }
  const close = (): void => {
    if (!dirty || confirm('Discard your changes?')) onClose()
  }

  /** With `kept`, the dialog stays open showing that saved program. */
  const commit = async (next: AppConfig, kept?: Program): Promise<void> => {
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
    const name = draft.name.trim()
    if (!name) return setError('Enter a name.')
    if (config.programs.some((p) => p.id !== draft.id && p.name.trim().toLowerCase() === name.toLowerCase()))
      return setError(`Another program is called "${name}".`)
    const next = { ...draft, name }
    const programs = original
      ? config.programs.map((p) => (p.id === original.id ? next : p))
      : [...config.programs, next]
    void commit({ ...config, programs }, keepOpen ? next : undefined)
  }

  const remove = (): void => {
    if (!original) return
    const question =
      devices.length > 0
        ? `${devices.length} device(s) use "${original.name}". Remove it and leave them without a program?`
        : `Remove "${original.name}"?`
    if (!confirm(question)) return
    void commit({
      ...config,
      programs: config.programs.filter((p) => p.id !== original.id),
      devices: config.devices.map((d) => (d.programId === original.id ? { ...d, programId: undefined } : d))
    })
  }

  return (
    <Modal
      className="program-dialog"
      title={original ? `Edit ${original.name}` : 'Add a program'}
      onClose={close}
      onSave={() => save(true)}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          {original && (
            <button className="danger" disabled={saving} onClick={remove}>
              Remove program
            </button>
          )}
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={() => save()}>
            {saving ? 'Saving…' : original ? 'Save' : 'Add program'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label>Name</label>
        <input
          ref={nameRef}
          placeholder={ph('e.g. Vision Kit v2')}
          value={draft.name}
          onChange={(e) => update({ name: e.target.value })}
        />
        {original && (
          <>
            <label>Installed on</label>
            <span className="muted">{devices.length === 0 ? 'no devices yet' : devices.map((d) => d.name).join(', ')}</span>
          </>
        )}
      </div>

      <h4 className="dialog-section">Checks</h4>
      <LinkList
        kind="check"
        ids={draft.checkIds}
        all={config.checks}
        detail={(id) => {
          const check = index.get(id)
          return `${check ? uniqueLeaves(leaves(check, index)).length : 0} core check(s)`
        }}
        onChange={(checkIds) => update({ checkIds })}
      />

      <h4 className="dialog-section">Actions</h4>
      <Hint>
        <p className="muted small">These become buttons on the screen of each device with this program.</p>
      </Hint>
      <LinkList
        kind="action"
        ids={draft.actionIds}
        all={[...actions.values()]}
        custom={custom}
        detail={(id) => (custom.has(id) ? 'JavaScript' : `${actions.get(id)?.steps.length ?? 0} step(s)`)}
        onChange={(actionIds) => update({ actionIds })}
      />
    </Modal>
  )
}

/** An ordered list of checks or actions, with a dropdown to add more. */
function LinkList(props: {
  kind: 'check' | 'action'
  ids: string[]
  all: { id: string; name: string }[]
  /** Ids of custom actions, badged as such. */
  custom?: Set<string>
  detail(id: string): string
  onChange(ids: string[]): void
}): React.JSX.Element {
  const { kind, ids, all, custom, detail, onChange } = props
  const byId = new Map(all.map((x) => [x.id, x]))
  const available = all.filter((x) => !ids.includes(x.id))
  const page = kind === 'check' ? 'Checks' : 'Actions'
  const move = (i: number, delta: number): void => {
    const next = [...ids]
    ;[next[i], next[i + delta]] = [next[i + delta], next[i]]
    onChange(next)
  }
  return (
    <>
      <ul className="program-checks">
        {ids.length === 0 && <li className="muted small">No {kind}s yet.</li>}
        {ids.map((id, i) => (
          <li key={id}>
            {custom?.has(id) ? (
              <span className="badge function-badge">Custom action</span>
            ) : (
              <span className={`badge ${kind === 'action' ? 'action-badge' : ''}`}>{kind === 'check' ? 'Check' : 'Action'}</span>
            )}
            <b>{byId.get(id)?.name ?? `(deleted ${kind})`}</b>
            <span className="muted small">{detail(id)}</span>
            <div className="spacer" />
            <button title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
              ↑
            </button>
            <button title="Move down" disabled={i === ids.length - 1} onClick={() => move(i, 1)}>
              ↓
            </button>
            <button className="danger" onClick={() => onChange(ids.filter((x) => x !== id))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <select
        className={`add-${kind}`}
        value=""
        disabled={available.length === 0}
        onChange={(e) => e.target.value && onChange([...ids, e.target.value])}
      >
        <option value="">
          {all.length === 0
            ? `Define ${kind}s on the ${page} page first`
            : available.length === 0
              ? `All ${kind}s are already added`
              : `+ Add ${kind}…`}
        </option>
        {available.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {custom?.has(x.id) ? '  (custom)' : ''}
          </option>
        ))}
      </select>
    </>
  )
}
