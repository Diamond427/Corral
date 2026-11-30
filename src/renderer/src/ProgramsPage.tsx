import { useEffect, useMemo, useState } from 'react'
import { indexChecks, leaves, uniqueLeaves } from '../../shared/checkTree'
import type { AppConfig, Program } from '../../shared/types'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
  onChecks(): void
}

function validate(programs: Program[]): string | null {
  const names = new Set<string>()
  for (const p of programs) {
    const name = p.name.trim()
    if (!name) return 'Every program needs a name.'
    if (names.has(name.toLowerCase())) return `Two programs are called "${name}".`
    names.add(name.toLowerCase())
  }
  return null
}

export default function ProgramsPage({ config, onSave, onChecks }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<Program[]>(config.programs)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => setDraft(config.programs), [config.programs])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config.programs)
  const index = useMemo(() => indexChecks(config.checks), [config.checks])

  const update = (id: string, patch: Partial<Program>): void =>
    setDraft((l) => l.map((p) => (p.id === id ? { ...p, ...patch } : p)))

  const save = async (): Promise<void> => {
    const problem = validate(draft)
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    try {
      const ids = new Set(draft.map((p) => p.id))
      const devices = config.devices.map((d) =>
        d.programId && !ids.has(d.programId) ? { ...d, programId: undefined } : d
      )
      await onSave({ ...config, programs: draft.map((p) => ({ ...p, name: p.name.trim() })), devices })
      setMessage({ kind: 'ok', text: 'Saved.' })
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Programs</h2>
        <div className="spacer" />
        {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
        <button
          onClick={() => setDraft((l) => [...l, { id: crypto.randomUUID(), name: '', checkIds: [] }])}
        >
          + New program
        </button>
        <button disabled={!dirty || saving} onClick={() => setDraft(config.programs)}>
          Revert
        </button>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      <p className="muted small">
        A program is what you install on a Jetson. Pick each device's program in <b>Settings</b>; <b>Run checks</b> on
        a device runs its program's checks. Checks are defined on the{' '}
        <button className="link" onClick={onChecks}>
          Checks
        </button>{' '}
        page.
      </p>

      {draft.length === 0 && <div className="panel muted">No programs yet. Press "+ New program".</div>}

      {draft.map((p) => {
        const devices = config.devices.filter((d) => d.programId === p.id)
        const available = config.checks.filter((c) => !p.checkIds.includes(c.id))
        const move = (i: number, delta: number): void => {
          const ids = [...p.checkIds]
          ;[ids[i], ids[i + delta]] = [ids[i + delta], ids[i]]
          update(p.id, { checkIds: ids })
        }
        return (
          <section key={p.id} className="panel program">
            <div className="check-editor-head">
              <span className="badge program-badge">Program</span>
              <input
                className="check-title"
                placeholder="Program name, e.g. Vision Kit v2"
                value={p.name}
                onChange={(e) => update(p.id, { name: e.target.value })}
              />
              <input
                className="grow"
                placeholder="Description (optional)"
                value={p.description ?? ''}
                onChange={(e) => update(p.id, { description: e.target.value || undefined })}
              />
              <button
                className="danger"
                onClick={() =>
                  (devices.length === 0 ||
                    confirm(`${devices.length} device(s) use "${p.name}". Remove it and leave them without a program?`)) &&
                  setDraft((l) => l.filter((x) => x.id !== p.id))
                }
              >
                Remove
              </button>
            </div>

            <div className="muted small">
              Installed on:{' '}
              {devices.length === 0 ? 'no devices yet' : devices.map((d) => d.name).join(', ')}
            </div>

            <ul className="program-checks">
              {p.checkIds.length === 0 && <li className="muted small">No checks yet.</li>}
              {p.checkIds.map((id, i) => {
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
                    <button title="Move down" disabled={i === p.checkIds.length - 1} onClick={() => move(i, 1)}>
                      ↓
                    </button>
                    <button
                      className="danger"
                      onClick={() => update(p.id, { checkIds: p.checkIds.filter((x) => x !== id) })}
                    >
                      Remove
                    </button>
                  </li>
                )
              })}
            </ul>

            <div className="row">
              <select
                value=""
                disabled={available.length === 0}
                onChange={(e) => e.target.value && update(p.id, { checkIds: [...p.checkIds, e.target.value] })}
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
            </div>
          </section>
        )
      })}
    </div>
  )
}
