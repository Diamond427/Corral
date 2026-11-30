import { useEffect, useMemo, useState } from 'react'
import type { AppConfig, CheckDef, DeviceStatus } from '../../shared/types'
import { api } from './api'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
}

function newCheck(type: CheckDef['type']): CheckDef {
  const base = { id: crypto.randomUUID(), name: '', path: '', enabled: true, groups: [] }
  return type === 'checksum'
    ? { ...base, type, algorithm: 'sha256', expectedHash: '' }
    : { ...base, type, pattern: '', recursive: false, operator: 'eq', expectedCount: undefined }
}

export default function ChecksPage({ config, statuses, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<CheckDef[]>(config.checks)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => setDraft(config.checks), [config.checks])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config.checks)
  const groups = useMemo(
    () => [...new Set(config.devices.map((d) => d.group).filter((g): g is string => !!g))].sort(),
    [config.devices]
  )
  const onlineDevices = config.devices.filter((d) => statuses[d.id]?.state === 'online')

  const update = (id: string, patch: Partial<CheckDef>): void =>
    setDraft((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)))

  const validate = (): string | null => {
    for (const c of draft) {
      const label = c.name || '(unnamed check)'
      if (!c.name.trim()) return 'Every check needs a name.'
      if (!c.path.trim()) return `${label}: enter a path.`
      if (c.type === 'checksum' && c.enabled && !c.expectedHash?.trim()) return `${label}: enter or capture the expected checksum.`
      if (c.type === 'fileCount' && c.enabled && c.expectedCount === undefined) return `${label}: enter the expected file count.`
    }
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validate()
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    try {
      await onSave({ ...config, checks: draft })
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
        <h2>Checks</h2>
        <div className="spacer" />
        {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
        <button onClick={() => setDraft((l) => [...l, newCheck('checksum')])}>+ Checksum check</button>
        <button onClick={() => setDraft((l) => [...l, newCheck('fileCount')])}>+ File count check</button>
        <button disabled={!dirty || saving} onClick={() => setDraft(config.checks)}>
          Revert
        </button>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      <p className="muted small">
        Checks only run when you press <b>Run checks</b> on the dashboard or a device screen. Use absolute paths such as{' '}
        <code>/opt/app/models/model.onnx</code>. A checksum of a directory covers every file inside it.
      </p>

      {draft.length === 0 && (
        <div className="panel muted">No checks yet. Add a checksum check or a file count check above.</div>
      )}

      {draft.map((c) => (
        <CheckEditor
          key={c.id}
          check={c}
          groups={groups}
          onlineDevices={onlineDevices}
          onChange={(patch) => update(c.id, patch)}
          onRemove={() => setDraft((l) => l.filter((x) => x.id !== c.id))}
          onDuplicate={() =>
            setDraft((l) => {
              const i = l.findIndex((x) => x.id === c.id)
              const copy = { ...c, id: crypto.randomUUID(), name: `${c.name} (copy)` }
              return [...l.slice(0, i + 1), copy, ...l.slice(i + 1)]
            })
          }
        />
      ))}
    </div>
  )
}

function CheckEditor(props: {
  check: CheckDef
  groups: string[]
  onlineDevices: AppConfig['devices']
  onChange(patch: Partial<CheckDef>): void
  onRemove(): void
  onDuplicate(): void
}): React.JSX.Element {
  const { check: c, groups, onlineDevices, onChange, onRemove, onDuplicate } = props
  const [probeDevice, setProbeDevice] = useState('')
  const [probing, setProbing] = useState(false)
  const [probeMsg, setProbeMsg] = useState('')

  const deviceId = onlineDevices.some((d) => d.id === probeDevice) ? probeDevice : onlineDevices[0]?.id

  const capture = async (): Promise<void> => {
    if (!deviceId) return
    setProbing(true)
    setProbeMsg('')
    try {
      const res = await api.probeCheck(deviceId, c)
      if (res.error) return setProbeMsg(res.error)
      if (c.type === 'checksum') onChange({ expectedHash: res.actual })
      else onChange({ expectedCount: Number(res.actual), operator: c.operator ?? 'eq' })
      const name = onlineDevices.find((d) => d.id === deviceId)?.name
      setProbeMsg(`Captured from ${name}.`)
    } finally {
      setProbing(false)
    }
  }

  const toggleGroup = (g: string): void =>
    onChange({ groups: c.groups.includes(g) ? c.groups.filter((x) => x !== g) : [...c.groups, g] })

  return (
    <section className={`panel check-editor ${c.enabled ? '' : 'disabled'}`}>
      <div className="check-editor-head">
        <span className="badge">{c.type === 'checksum' ? 'Checksum' : 'File count'}</span>
        <input
          className="check-title"
          placeholder="Check name, e.g. Model file"
          value={c.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <label className="inline">
          <input type="checkbox" checked={c.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
          Enabled
        </label>
        <div className="spacer" />
        <button onClick={onDuplicate}>Duplicate</button>
        <button className="danger" onClick={onRemove}>
          Remove
        </button>
      </div>

      <div className="form-grid wide">
        <label>{c.type === 'checksum' ? 'File or directory' : 'Directory'}</label>
        <input
          className="mono"
          placeholder={c.type === 'checksum' ? '/opt/app/models/model.onnx' : '/opt/app/models'}
          value={c.path}
          onChange={(e) => onChange({ path: e.target.value })}
        />

        {c.type === 'checksum' ? (
          <>
            <label>Algorithm</label>
            <select
              value={c.algorithm ?? 'sha256'}
              onChange={(e) => onChange({ algorithm: e.target.value as CheckDef['algorithm'], expectedHash: '' })}
            >
              <option value="sha256">SHA-256</option>
              <option value="md5">MD5</option>
            </select>
            <label>Expected checksum</label>
            <input
              className="mono"
              placeholder="paste it, or capture it from a known-good device below"
              value={c.expectedHash ?? ''}
              onChange={(e) => onChange({ expectedHash: e.target.value.trim() })}
            />
          </>
        ) : (
          <>
            <label>File name pattern</label>
            <input
              className="mono"
              placeholder="*.onnx  (empty = all files)"
              value={c.pattern ?? ''}
              onChange={(e) => onChange({ pattern: e.target.value })}
            />
            <label>Include subfolders</label>
            <input
              type="checkbox"
              className="left"
              checked={!!c.recursive}
              onChange={(e) => onChange({ recursive: e.target.checked })}
            />
            <label>Expected count</label>
            <div className="row">
              <select
                value={c.operator ?? 'eq'}
                onChange={(e) => onChange({ operator: e.target.value as CheckDef['operator'] })}
              >
                <option value="eq">exactly</option>
                <option value="gte">at least</option>
                <option value="lte">at most</option>
              </select>
              <input
                className="narrow"
                type="number"
                min={0}
                value={c.expectedCount ?? ''}
                onChange={(e) => onChange({ expectedCount: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
              <span className="muted">files</span>
            </div>
          </>
        )}

        <label>Run on</label>
        <div className="row wrap">
          {groups.length === 0 && <span className="muted small">All devices (no groups defined)</span>}
          {groups.length > 0 && (
            <>
              <span className="muted small">{c.groups.length === 0 ? 'All devices' : 'Only groups:'}</span>
              {groups.map((g) => (
                <label key={g} className="chip">
                  <input type="checkbox" checked={c.groups.includes(g)} onChange={() => toggleGroup(g)} />
                  {g}
                </label>
              ))}
            </>
          )}
        </div>

        <label>Run as root</label>
        <label className="inline">
          <input type="checkbox" checked={!!c.sudo} onChange={(e) => onChange({ sudo: e.target.checked || undefined })} />
          <span className="muted small">use sudo with the device's stored password (for files the user can't read)</span>
        </label>

        <label>Capture expected</label>
        <div className="row">
          <select
            value={deviceId ?? ''}
            disabled={onlineDevices.length === 0}
            onChange={(e) => setProbeDevice(e.target.value)}
          >
            {onlineDevices.length === 0 && <option value="">no device online</option>}
            {onlineDevices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button disabled={!deviceId || !c.path.trim() || probing} onClick={() => void capture()}>
            {probing ? 'Reading…' : c.type === 'checksum' ? 'Use its checksum' : 'Use its count'}
          </button>
          {probeMsg && <span className="muted small">{probeMsg}</span>}
        </div>
      </div>
    </section>
  )
}
