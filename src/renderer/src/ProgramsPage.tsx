import { useEffect, useMemo, useRef, useState } from 'react'
import { indexChecks, leaves, uniqueLeaves } from '../../shared/checkTree'
import type { AppConfig, Check, Program } from '../../shared/types'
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

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Programs</h2>
      </div>

      <Hint>
        <p className="muted small">
          A program is what you install on a Jetson. Pick each device's program when you add it on the dashboard (or with
          Edit device… in its right-click menu); <b>Run checks</b> on a device runs its program's checks. Double-click a
          program to edit it. Checks are defined on the{' '}
          <button className="link" onClick={onChecks}>
            Checks
          </button>{' '}
          page.
        </p>
      </Hint>

      {config.programs.length === 0 && <div className="panel muted">No programs yet.</div>}

      <div className="item-list">
        {config.programs.map((p) => {
          const devices = config.devices.filter((d) => d.programId === p.id)
          const checks = p.checkIds.map((id) => index.get(id)).filter((c): c is Check => !!c)
          const summary = checks.length > 0 ? checks.map((c) => c.name).join(', ') : 'No checks'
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

      {dialog && (
        <ProgramDialog config={config} program={dialog.program} onSave={onSave} onClose={() => setDialog(null)} />
      )}

      <button className="fab" title="Add a program" aria-label="Add a program" onClick={() => setDialog({})}>
        +
      </button>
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
  const [original] = useState(props.program)
  const [initial] = useState<Program>(() => original ?? { id: crypto.randomUUID(), name: '', checkIds: [] })
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const index = indexChecks(config.checks)
  const devices = config.devices.filter((d) => original && d.programId === original.id)
  const available = config.checks.filter((c) => !draft.checkIds.includes(c.id))
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)

  const update = (patch: Partial<Program>): void => {
    setDraft((p) => ({ ...p, ...patch }))
    setError('')
  }
  const move = (i: number, delta: number): void => {
    const ids = [...draft.checkIds]
    ;[ids[i], ids[i + delta]] = [ids[i + delta], ids[i]]
    update({ checkIds: ids })
  }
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
    const name = draft.name.trim()
    if (!name) return setError('Enter a name.')
    if (config.programs.some((p) => p.id !== draft.id && p.name.trim().toLowerCase() === name.toLowerCase()))
      return setError(`Another program is called "${name}".`)
    const next = { ...draft, name }
    const programs = original
      ? config.programs.map((p) => (p.id === original.id ? next : p))
      : [...config.programs, next]
    void commit({ ...config, programs })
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
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={save}>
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

      <ul className="program-checks">
        {draft.checkIds.length === 0 && <li className="muted small">No checks yet.</li>}
        {draft.checkIds.map((id, i) => {
          const check = index.get(id)
          const count = check ? uniqueLeaves(leaves(check, index)).length : 0
          return (
            <li key={id}>
              <span className="badge">Check</span>
              <b>{check?.name ?? '(deleted check)'}</b>
              <span className="muted small">{count} core check(s)</span>
              <div className="spacer" />
              <button title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button title="Move down" disabled={i === draft.checkIds.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button className="danger" onClick={() => update({ checkIds: draft.checkIds.filter((x) => x !== id) })}>
                Remove
              </button>
            </li>
          )
        })}
      </ul>

      <select
        value=""
        disabled={available.length === 0}
        onChange={(e) => e.target.value && update({ checkIds: [...draft.checkIds, e.target.value] })}
      >
        <option value="">
          {config.checks.length === 0
            ? 'Define checks on the Checks page first'
            : available.length === 0
              ? 'All checks are already added'
              : '+ Add check…'}
        </option>
        {available.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </Modal>
  )
}
