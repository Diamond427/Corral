import { useEffect, useState } from 'react'
import type { AppConfig, CustomButton } from '../../shared/types'
import { api } from './api'
import { Hint, VerboseContext } from './verbose'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
}

export default function Settings({ config, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<AppConfig>(config)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  useEffect(() => setDraft(config), [config])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config)
  const setButton = (id: string, patch: Partial<CustomButton>): void =>
    setDraft((d) => ({ ...d, buttons: d.buttons.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

  const moveButton = (index: number, delta: number): void =>
    setDraft((d) => {
      const buttons = [...d.buttons]
      const target = index + delta
      if (target < 0 || target >= buttons.length) return d
      ;[buttons[index], buttons[target]] = [buttons[target], buttons[index]]
      return { ...d, buttons }
    })

  const validate = (): string | null => {
    for (const b of draft.buttons) if (!b.label || !b.command) return 'Every button needs a label and a command.'
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validate()
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    try {
      await onSave(draft)
      setMessage({ kind: 'ok', text: 'Saved.' })
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setSaving(false)
    }
  }

  // Preview the verbose switch on this page before it is saved.
  return (
    <VerboseContext.Provider value={draft.verbose}>
      <div className="settings">
        <div className="settings-bar">
          <h2>Settings</h2>
          <div className="spacer" />
          {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
          <button onClick={() => void api.openConfigFolder()}>Open config folder</button>
          <button disabled={!dirty || saving} onClick={() => setDraft(config)}>
            Revert
          </button>
          <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>

        <section className="panel">
          <h3>General</h3>
          <div className="form-grid">
            <label>Default username</label>
            <input
              value={draft.defaultUsername}
              onChange={(e) => setDraft((d) => ({ ...d, defaultUsername: e.target.value.trim() }))}
            />
            <label>Default password</label>
            <input
              type="password"
              placeholder={draft.hasDefaultPassword ? (draft.verbose ? '•••••• (stored, type to change)' : 'stored') : undefined}
              value={draft.defaultPassword ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, defaultPassword: e.target.value || undefined }))}
            />
            <label>Status refresh</label>
            <div className="row">
              <input
                className="narrow"
                type="number"
                min={1}
                step={1}
                value={draft.pollIntervalMs / 1000}
                onChange={(e) => setDraft((d) => ({ ...d, pollIntervalMs: Math.max(1, Number(e.target.value)) * 1000 }))}
              />
              <span className="muted">seconds</span>
            </div>
            <label>Verbose</label>
            <label className="inline">
              <input
                type="checkbox"
                checked={draft.verbose}
                onChange={(e) => setDraft((d) => ({ ...d, verbose: e.target.checked }))}
              />
              <Hint>
                <span className="muted small">show instructions, examples and detailed placeholders</span>
              </Hint>
            </label>
          </div>
          <Hint>
            <p className="muted small">
              Passwords are stored encrypted in <code>vault.json</code> with your master password (AES-256-GCM, scrypt).
              To move to a new PC, copy <code>config.json</code> and <code>vault.json</code> from the config folder; unlock
              there with the same master password. The status dot only checks that the SSH port answers; nothing logs
              in until you open a device or run its checks.
            </p>
          </Hint>
        </section>

        <section className="panel">
          <h3>Custom buttons</h3>
          <Hint>
            <p className="muted small">
              <b>exec</b> runs the command in the background and shows its output. Tick <b>sudo</b> to run it as root using the device's stored password.{' '}
              <b>terminal</b> types the command into the open terminal, for interactive programs.
            </p>
          </Hint>
          <table className="table">
            <thead>
              <tr>
                <th />
                <th>Label</th>
                <th>Command</th>
                <th>Mode</th>
                <th>sudo</th>
                <th>Confirm</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.buttons.map((b, i) => (
                <tr key={b.id}>
                  <td className="nowrap">
                    <button onClick={() => moveButton(i, -1)} disabled={i === 0}>
                      ↑
                    </button>
                    <button onClick={() => moveButton(i, 1)} disabled={i === draft.buttons.length - 1}>
                      ↓
                    </button>
                  </td>
                  <td>
                    <input value={b.label} onChange={(e) => setButton(b.id, { label: e.target.value })} />
                  </td>
                  <td className="wide">
                    <input
                      className="mono"
                      value={b.command}
                      onChange={(e) => setButton(b.id, { command: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      value={b.target}
                      onChange={(e) => {
                        const target = e.target.value as CustomButton['target']
                        setButton(b.id, { target, sudo: target === 'exec' ? b.sudo : undefined })
                      }}
                    >
                      <option value="exec">exec</option>
                      <option value="terminal">terminal</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      disabled={b.target !== 'exec'}
                      checked={!!b.sudo}
                      onChange={(e) => setButton(b.id, { sudo: e.target.checked || undefined })}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={!!b.confirm}
                      onChange={(e) => setButton(b.id, { confirm: e.target.checked || undefined })}
                    />
                  </td>
                  <td>
                    <button
                      className="danger"
                      onClick={() => setDraft((x) => ({ ...x, buttons: x.buttons.filter((y) => y.id !== b.id) }))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            onClick={() =>
              setDraft((d) => ({
                ...d,
                buttons: [...d.buttons, { id: crypto.randomUUID(), label: '', command: '', target: 'exec' }]
              }))
            }
          >
            + Add button
          </button>
        </section>

        <ChangeMasterPassword />
      </div>
    </VerboseContext.Provider>
  )
}

function ChangeMasterPassword(): React.JSX.Element {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const submit = async (): Promise<void> => {
    if (next.length < 8) return setMessage({ kind: 'error', text: 'Use at least 8 characters.' })
    if (next !== repeat) return setMessage({ kind: 'error', text: 'The new passwords do not match.' })
    setBusy(true)
    try {
      const ok = await api.changeMaster(current, next)
      setMessage(ok ? { kind: 'ok', text: 'Master password changed.' } : { kind: 'error', text: 'Current password is wrong.' })
      if (ok) {
        setCurrent('')
        setNext('')
        setRepeat('')
      }
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel">
      <h3>Master password</h3>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input type="password" placeholder="Current" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <input type="password" placeholder="New" value={next} onChange={(e) => setNext(e.target.value)} />
        <input type="password" placeholder="Repeat new" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        <button type="submit" disabled={busy || !current || !next}>
          {busy ? 'Working…' : 'Change'}
        </button>
        {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
      </form>
    </section>
  )
}
