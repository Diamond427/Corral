import { useEffect, useRef, useState } from 'react'
import type { AppConfig, DeviceConfig } from '../../shared/types'
import { nameFromHost } from '../../shared/naming'
import { api } from './api'
import { usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  /** Omit to add a new device. */
  device?: DeviceConfig
  onSave(config: AppConfig): Promise<void>
  onClose(): void
  onRemoved?(): void
}

function hasAdvanced(d: DeviceConfig): boolean {
  return d.port !== 22 || !!d.username || !!d.group || d.auth !== 'default'
}

export default function DeviceDialog(props: Props): React.JSX.Element {
  const { config, onSave, onClose, onRemoved } = props
  // Kept from when the dialog opened, so it doesn't turn into an add dialog once the device is removed.
  const [device] = useState(props.device)
  const [draft, setDraft] = useState<DeviceConfig>(
    () => device ?? { id: crypto.randomUUID(), name: '', host: '', port: 22, username: '', auth: 'default' }
  )
  const [advanced, setAdvanced] = useState(() => (device ? hasAdvanced(device) : false))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const first = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => first.current?.focus(), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const set = (patch: Partial<DeviceConfig>): void => {
    setDraft((d) => ({ ...d, ...patch }))
    setError('')
  }
  const groups = [...new Set(config.devices.map((d) => d.group).filter((g): g is string => !!g))].sort()

  const validate = (): string | null => {
    const host = draft.host.trim()
    if (!host) return 'Enter the IP address.'
    if (config.devices.some((d) => d.id !== draft.id && d.host === host && d.port === draft.port))
      return `${host} is already in the list.`
    if (!draft.username && !config.defaultUsername) return 'Enter a username (Advanced), or set a default in Settings.'
    if (draft.auth === 'default' && !config.hasDefaultPassword)
      return 'Set the default password in Settings, or choose another login under Advanced.'
    if (draft.auth === 'custom' && !draft.hasPassword && !draft.password) return 'Enter the password (Advanced).'
    if (draft.auth === 'key' && !draft.privateKeyPath) return 'Choose an SSH private key file (Advanced).'
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validate()
    if (problem) {
      if (problem.includes('Advanced')) setAdvanced(true)
      return setError(problem)
    }
    setSaving(true)
    try {
      const host = draft.host.trim()
      const next = { ...draft, host, name: nameFromHost(host) }
      const devices = device
        ? config.devices.map((d) => (d.id === device.id ? next : d))
        : [...config.devices, next]
      await onSave({ ...config, devices })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!device || !confirm(`Remove ${device.host}? Its stored password is deleted too.`)) return
    setSaving(true)
    try {
      await onSave({ ...config, devices: config.devices.filter((d) => d.id !== device.id) })
      onRemoved?.()
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setSaving(false)
    }
  }

  const pickKey = async (): Promise<void> => {
    const path = await api.pickKeyFile()
    if (path) set({ privateKeyPath: path })
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="modal device-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="modal-head">
          <h3>{device ? `Edit ${device.host}` : 'Add a Jetson'}</h3>
        </div>
        <div className="modal-body">
          <div className="form-grid">
            <label>IP address</label>
            <input
              ref={first}
              className="mono"
              placeholder={ph('192.168.1.101')}
              value={draft.host}
              onChange={(e) => set({ host: e.target.value.trim() })}
            />
            <label>Program</label>
            <select value={draft.programId ?? ''} onChange={(e) => set({ programId: e.target.value || undefined })}>
              <option value="">{config.programs.length === 0 ? 'No programs defined yet' : 'No program'}</option>
              {config.programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <button type="button" className="link advanced-toggle" onClick={() => setAdvanced((a) => !a)}>
            {advanced ? '▾' : '▸'} Advanced
          </button>

          {advanced && (
            <div className="form-grid">
              <label>Port</label>
              <input
                className="narrow"
                type="number"
                value={draft.port}
                onChange={(e) => set({ port: Number(e.target.value) || 22 })}
              />
              <label>Username</label>
              <input
                placeholder={config.defaultUsername ? `${config.defaultUsername} (default)` : undefined}
                value={draft.username}
                onChange={(e) => set({ username: e.target.value.trim() })}
              />
              <label>Group</label>
              <input
                list="device-groups"
                placeholder={ph('optional, e.g. Line A')}
                value={draft.group ?? ''}
                onChange={(e) => set({ group: e.target.value || undefined })}
              />
              <datalist id="device-groups">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
              <label>Login</label>
              <select value={draft.auth} onChange={(e) => set({ auth: e.target.value as DeviceConfig['auth'] })}>
                <option value="default">Default password</option>
                <option value="custom">Own password</option>
                <option value="key">SSH key</option>
              </select>
              {draft.auth === 'custom' && (
                <>
                  <label>Password</label>
                  <input
                    type="password"
                    placeholder={draft.hasPassword ? ph('•••••• (stored, type to change)', 'stored') : undefined}
                    value={draft.password ?? ''}
                    onChange={(e) => set({ password: e.target.value || undefined })}
                  />
                </>
              )}
              {draft.auth === 'key' && (
                <>
                  <label>Key file</label>
                  <div className="row">
                    <input
                      value={draft.privateKeyPath ?? ''}
                      placeholder={ph('C:\\Users\\you\\.ssh\\id_ed25519')}
                      onChange={(e) => set({ privateKeyPath: e.target.value || undefined })}
                    />
                    <button type="button" onClick={() => void pickKey()}>
                      …
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {error && <div className="msg-error small dialog-error">{error}</div>}
        </div>
        <div className="modal-foot">
          {device && (
            <button type="button" className="danger" disabled={saving} onClick={() => void remove()}>
              Remove device
            </button>
          )}
          <div className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? 'Saving…' : device ? 'Save' : 'Add device'}
          </button>
        </div>
      </form>
    </div>
  )
}
