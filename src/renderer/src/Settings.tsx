import { useEffect, useState } from 'react'
import type { AppConfig, CustomButton, DeviceConfig, Program } from '../../shared/types'
import { api } from './api'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
}

const MAX_DEVICES = 30

function newDevice(partial: Partial<DeviceConfig> = {}): DeviceConfig {
  return { id: crypto.randomUUID(), name: '', host: '', port: 22, username: '', auth: 'default', ...partial }
}

export default function Settings({ config, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<AppConfig>(config)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [bulkText, setBulkText] = useState('')
  const [bulkGroup, setBulkGroup] = useState('')
  const [bulkProgram, setBulkProgram] = useState('')

  useEffect(() => setDraft(config), [config])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config)
  const defaultPasswordAvailable = !!draft.defaultPassword || !!draft.hasDefaultPassword

  const setDevice = (id: string, patch: Partial<DeviceConfig>): void =>
    setDraft((d) => ({ ...d, devices: d.devices.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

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

  const pickKey = async (id: string): Promise<void> => {
    const path = await api.pickKeyFile()
    if (path) setDevice(id, { privateKeyPath: path })
  }

  const addBulk = (): void => {
    const added: DeviceConfig[] = []
    for (const line of bulkText.split(/\r?\n/)) {
      const [name, host, username, port] = line.split(',').map((s) => s.trim())
      if (!name || !host) continue
      added.push(newDevice({ name, host, username: username ?? '', port: Number(port) || 22, group: bulkGroup || undefined, programId: bulkProgram || undefined }))
    }
    setDraft((d) => ({ ...d, devices: [...d.devices, ...added] }))
    setBulkText('')
  }

  const validate = (): string | null => {
    if (draft.devices.length > MAX_DEVICES) return `At most ${MAX_DEVICES} devices are supported.`
    for (const d of draft.devices) {
      const label = d.name || d.host || '(unnamed device)'
      if (!d.name || !d.host) return `${label}: name and host are required.`
      if (!d.username && !draft.defaultUsername) return `${label}: enter a user or set a default username.`
      if (d.auth === 'default' && !defaultPasswordAvailable) return `${label}: set the default password first.`
      if (d.auth === 'custom' && !d.hasPassword && !d.password) return `${label}: enter its password.`
      if (d.auth === 'key' && !d.privateKeyPath) return `${label}: choose an SSH private key file.`
    }
    for (const b of draft.buttons) if (!b.label || !b.command) return 'Every button needs a label and a command.'
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validate()
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    try {
      await onSave(draft)
      setMessage({ kind: 'ok', text: 'Saved. Connections were updated.' })
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setSaving(false)
    }
  }

  return (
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
            placeholder="nvidia"
            onChange={(e) => setDraft((d) => ({ ...d, defaultUsername: e.target.value.trim() }))}
          />
          <label>Default password</label>
          <input
            type="password"
            placeholder={draft.hasDefaultPassword ? '•••••• (stored, type to change)' : 'used by devices set to "Default password"'}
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
        </div>
        <p className="muted small">
          Passwords are stored encrypted in <code>vault.json</code> with your master password (AES-256-GCM, scrypt).
          To move to a new PC, copy <code>config.json</code> and <code>vault.json</code> from the config folder; unlock
          there with the same master password.
        </p>
      </section>

      <section className="panel">
        <h3>
          Devices <span className="muted">({draft.devices.length}/{MAX_DEVICES})</span>
        </h3>
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Host / IP</th>
              <th>Port</th>
              <th>User</th>
              <th>Group</th>
              <th>Program</th>
              <th>Login</th>
              <th>Password / key file</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {draft.devices.map((d) => (
              <tr key={d.id}>
                <td>
                  <input value={d.name} onChange={(e) => setDevice(d.id, { name: e.target.value })} />
                </td>
                <td>
                  <input value={d.host} onChange={(e) => setDevice(d.id, { host: e.target.value.trim() })} />
                </td>
                <td>
                  <input
                    className="narrow"
                    type="number"
                    value={d.port}
                    onChange={(e) => setDevice(d.id, { port: Number(e.target.value) || 22 })}
                  />
                </td>
                <td>
                  <input
                    value={d.username}
                    placeholder={draft.defaultUsername || 'user'}
                    onChange={(e) => setDevice(d.id, { username: e.target.value.trim() })}
                  />
                </td>
                <td>
                  <input
                    value={d.group ?? ''}
                    onChange={(e) => setDevice(d.id, { group: e.target.value || undefined })}
                  />
                </td>
                <td>
                  <ProgramSelect
                    programs={draft.programs}
                    value={d.programId}
                    onChange={(programId) => setDevice(d.id, { programId })}
                  />
                </td>
                <td>
                  <select
                    value={d.auth}
                    onChange={(e) => setDevice(d.id, { auth: e.target.value as DeviceConfig['auth'] })}
                  >
                    <option value="default">Default password</option>
                    <option value="custom">Own password</option>
                    <option value="key">SSH key</option>
                  </select>
                </td>
                <td>
                  {d.auth === 'default' && <span className="muted small">uses the default password</span>}
                  {d.auth === 'custom' && (
                    <input
                      type="password"
                      placeholder={d.hasPassword ? '•••••• (stored, type to change)' : 'password'}
                      value={d.password ?? ''}
                      onChange={(e) => setDevice(d.id, { password: e.target.value || undefined })}
                    />
                  )}
                  {d.auth === 'key' && (
                    <div className="row">
                      <input
                        value={d.privateKeyPath ?? ''}
                        placeholder="C:\Users\you\.ssh\id_ed25519"
                        onChange={(e) => setDevice(d.id, { privateKeyPath: e.target.value || undefined })}
                      />
                      <button onClick={() => void pickKey(d.id)}>…</button>
                    </div>
                  )}
                </td>
                <td>
                  <button
                    className="danger"
                    onClick={() => setDraft((x) => ({ ...x, devices: x.devices.filter((y) => y.id !== d.id) }))}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          disabled={draft.devices.length >= MAX_DEVICES}
          onClick={() => setDraft((d) => ({ ...d, devices: [...d.devices, newDevice()] }))}
        >
          + Add device
        </button>

        <div className="bulk">
          <h4>Bulk add</h4>
          <p className="muted small">
            One device per line: <code>name,host[,user][,port]</code>. New devices use the default username and
            default password; switch any of them to "Own password" afterwards.
          </p>
          <textarea
            rows={5}
            placeholder={'jetson-01,192.168.1.101\njetson-02,192.168.1.102,ubuntu'}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
          />
          <div className="row">
            <input placeholder="Group (optional)" value={bulkGroup} onChange={(e) => setBulkGroup(e.target.value)} />
            <ProgramSelect
              programs={draft.programs}
              value={bulkProgram || undefined}
              onChange={(id) => setBulkProgram(id ?? '')}
            />
            <button className="primary" disabled={!bulkText.trim()} onClick={addBulk}>
              Add lines
            </button>
          </div>
        </div>
      </section>

      <section className="panel">
        <h3>Custom buttons</h3>
        <p className="muted small">
          <b>exec</b> runs the command in the background and shows its output (also usable from the dashboard on many
          devices at once). Tick <b>sudo</b> to run it as root using the device's stored password.{' '}
          <b>terminal</b> types the command into the open terminal, for interactive programs.
        </p>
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
  )
}

function ProgramSelect(props: {
  programs: Program[]
  value?: string
  onChange(programId: string | undefined): void
}): React.JSX.Element {
  const { programs, value, onChange } = props
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{programs.length === 0 ? 'No programs defined' : 'No program'}</option>
      {programs.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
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
