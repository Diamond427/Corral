import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CORE_LABEL,
  OPERATOR_SIGN,
  SIZE_UNITS,
  coreLabel,
  indexChecks,
  leaves,
  reaches,
  uniqueLeaves,
  usersOf,
  withoutCheck,
  type Catalog,
  type CheckIndex
} from '../../shared/checkTree'
import type {
  AppConfig,
  Check,
  CheckGroup,
  CheckPart,
  CoreCheck,
  CoreType,
  DeviceConfig,
  DeviceStatus,
  SizeUnit
} from '../../shared/types'
import { api } from './api'
import Modal from './Modal'
import { Hint, usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
}

type Kind = CoreType | 'group'

const KIND_LABEL: Record<Kind, string> = { ...CORE_LABEL, group: 'Group' }
const UNITS = Object.keys(SIZE_UNITS) as SizeUnit[]

const newId = (): string => crypto.randomUUID()
const kindOf = (c: Check): Kind => (c.kind === 'core' ? c.type : 'group')

function newCore(type: CoreType, name = '', id = newId()): CoreCheck {
  const base = { kind: 'core' as const, id, name, path: '' }
  if (type === 'checksum') return { ...base, type, algorithm: 'cksum', expectedHash: '' }
  const files = { pattern: '', recursive: false }
  if (type === 'fileCount') return { ...base, type, ...files, operator: 'eq', expectedCount: undefined }
  return { ...base, type, ...files, operator: 'gte', expectedSize: undefined, sizeUnit: 'MiB' }
}

/** Expresses captured bytes in a readable unit, rounded so the device it came from still passes. */
function sizeFromBytes(bytes: number, operator: CoreCheck['operator']): Pick<CoreCheck, 'expectedSize' | 'sizeUnit'> {
  const unit = [...UNITS].reverse().find((u) => bytes >= SIZE_UNITS[u]) ?? 'B'
  const exact = bytes / SIZE_UNITS[unit]
  if (operator === 'gte') return { expectedSize: Math.floor(exact * 100) / 100, sizeUnit: unit }
  if (operator === 'lte') return { expectedSize: Math.ceil(exact * 100) / 100, sizeUnit: unit }
  return Number.isInteger(exact) ? { expectedSize: exact, sizeUnit: unit } : { expectedSize: bytes, sizeUnit: 'B' }
}

function newCheck(kind: Kind, name: string, id: string): Check {
  return kind === 'group' ? { kind: 'group', id, name, items: [] } : newCore(kind, name, id)
}

function coreProblem(c: CoreCheck, label: string): string | null {
  if (!c.path.trim()) return `${label}: enter a path.`
  if (c.type === 'checksum' && !c.expectedHash?.trim()) return `${label}: enter or capture the expected checksum.`
  if (c.type === 'fileCount' && c.expectedCount === undefined) return `${label}: enter the expected file count.`
  if (c.type === 'fileSize' && c.expectedSize === undefined) return `${label}: enter the expected size.`
  return null
}

function validate(check: Check, others: Check[]): string | null {
  const name = check.name.trim()
  if (!name) return 'Enter a name.'
  if (others.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) return `Another check is called "${name}".`
  if (check.kind === 'core') return coreProblem(check, name)
  if (check.items.length === 0) return 'Add a checksum, file count or file size check, or an existing check.'
  for (const p of check.items) {
    const problem = p.kind === 'core' ? coreProblem(p, coreLabel(p)) : null
    if (problem) return problem
  }
  return null
}

function coreSummary(c: CoreCheck): string {
  const root = c.sudo ? ' · as root' : ''
  if (c.type === 'checksum') return `${c.path} · ${c.algorithm ?? 'cksum'}${root}`
  const where = `${c.path}${c.pattern ? `/${c.pattern}` : ''}${c.recursive ? ' (with subfolders)' : ''}`
  const sign = OPERATOR_SIGN[c.operator ?? 'eq']
  if (c.type === 'fileSize') return `${where} ${sign} ${c.expectedSize ?? '?'} ${c.sizeUnit ?? 'B'}${root}`
  return `${where} ${sign} ${c.expectedCount ?? '?'} files${root}`
}

export function describe(check: Check, index: CheckIndex): string {
  if (check.kind === 'core') return coreSummary(check)
  const cores = uniqueLeaves(leaves(check, index))
  if (cores.length === 0) return 'Empty'
  return `${cores.length} core check(s): ${cores.map((l) => coreLabel(l.core)).join(', ')}`
}

function usedByText(id: string, catalog: Catalog): string[] {
  const users = usersOf(id, catalog)
  return [
    ...users.programs.map((p) => `program ${p.name}`),
    ...users.actions.map((a) => `action ${a.name}`),
    ...users.checks.map((c) => c.name)
  ]
}

export default function ChecksPage({ config, statuses, onSave }: Props): React.JSX.Element {
  const [dialog, setDialog] = useState<{ check?: Check } | null>(null)
  const [filePath, setFilePath] = useState('')

  useEffect(() => void api.checksFilePath().then(setFilePath), [])

  const index = useMemo(() => indexChecks(config.checks), [config.checks])

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Checks</h2>
      </div>

      <Hint>
        <p className="muted small">
          A check is a <b>checksum</b>, <b>file count</b> or <b>file size</b> check, or a <b>group</b> of them and other existing checks
          that passes when everything inside passes. Double-click a check to edit it, and add checks to programs on the
          Programs page. Checks only run when you press <b>Run checks</b> on a device's screen.
        </p>
        {filePath && (
          <p className="muted small">
            Checks and programs are saved to <code>{filePath}</code>, next to the app.{' '}
            <button className="link" onClick={() => void api.showChecksFile()}>
              Show file
            </button>
          </p>
        )}
      </Hint>

      {config.checks.length === 0 && <div className="panel muted">No checks yet.</div>}

      <div className="item-list">
        {config.checks.map((check) => {
          const usedBy = usedByText(check.id, config)
          const summary = describe(check, index)
          return (
            <div
              key={check.id}
              className={`panel item-row ${check.kind === 'group' ? 'check-group' : ''}`}
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ check })}
            >
              <span className={`badge ${check.kind === 'group' ? 'group-badge' : ''}`}>{KIND_LABEL[kindOf(check)]}</span>
              <b className="item-name">{check.name}</b>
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

      {dialog && (
        <CheckDialog
          config={config}
          statuses={statuses}
          check={dialog.check}
          onSave={onSave}
          onClose={() => setDialog(null)}
        />
      )}

      <button className="fab" title="Add a check" aria-label="Add a check" onClick={() => setDialog({})}>
        +
      </button>
    </div>
  )
}

function CheckDialog(props: {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** Omit to add a new check. */
  check?: Check
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, statuses, onSave, onClose } = props
  const [original] = useState(props.check)
  const [initial] = useState<Check>(() => original ?? newCheck('checksum', '', newId()))
  const [draft, setDraft] = useState<Check>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const others = config.checks.filter((c) => c.id !== draft.id)
  const index = indexChecks([...others, draft])
  const onlineDevices = config.devices.filter((d) => statuses[d.id]?.state === 'online')
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const kind = kindOf(draft)

  const update = (next: Check): void => {
    setDraft(next)
    setError('')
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
    const problem = validate(draft, others)
    if (problem) return setError(problem)
    const next: Check = { ...draft, name: draft.name.trim() }
    const checks = original ? config.checks.map((c) => (c.id === original.id ? next : c)) : [...config.checks, next]
    void commit({ ...config, checks })
  }

  const remove = (): void => {
    if (!original) return
    const usedBy = usedByText(original.id, config)
    const question =
      usedBy.length > 0
        ? `"${original.name}" is used by ${usedBy.join(', ')}. Remove it from there too?`
        : `Remove "${original.name}"?`
    if (confirm(question)) void commit({ ...config, ...withoutCheck(config, original.id) })
  }

  return (
    <Modal
      className="check-dialog"
      title={original ? `Edit ${original.name}` : 'Add a check'}
      onClose={close}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          {original && (
            <button className="danger" disabled={saving} onClick={remove}>
              Remove check
            </button>
          )}
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={save}>
            {saving ? 'Saving…' : original ? 'Save' : 'Add check'}
          </button>
        </>
      }
    >
      <div className="form-grid wide">
        <label>Name</label>
        <input
          ref={nameRef}
          className="check-title"
          placeholder={ph('e.g. Model files')}
          value={draft.name}
          onChange={(e) => update({ ...draft, name: e.target.value })}
        />
        <label>Type</label>
        {original ? (
          <span>{KIND_LABEL[kind]}</span>
        ) : (
          <select value={kind} onChange={(e) => update(newCheck(e.target.value as Kind, draft.name, draft.id))}>
            <option value="checksum">Checksum check</option>
            <option value="fileCount">File count check</option>
            <option value="fileSize">File size check</option>
            <option value="group">Group of checks</option>
          </select>
        )}
      </div>

      {draft.kind === 'core' ? (
        <CoreFields core={draft} onlineDevices={onlineDevices} onChange={(patch) => update({ ...draft, ...patch })} />
      ) : (
        <GroupEditor group={draft} index={index} others={others} onlineDevices={onlineDevices} onChange={update} />
      )}
    </Modal>
  )
}

export function swap<T extends { id: string }>(list: T[], id: string, delta: -1 | 1): T[] {
  const i = list.findIndex((x) => x.id === id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= list.length) return list
  const next = [...list]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

export interface Move {
  first: boolean
  last: boolean
  onMove(delta: -1 | 1): void
}

export function MoveButtons(props: Move): React.JSX.Element {
  return (
    <>
      <button title="Move up" disabled={props.first} onClick={() => props.onMove(-1)}>
        ↑
      </button>
      <button title="Move down" disabled={props.last} onClick={() => props.onMove(1)}>
        ↓
      </button>
    </>
  )
}

function GroupEditor(props: {
  group: CheckGroup
  index: CheckIndex
  others: Check[]
  onlineDevices: DeviceConfig[]
  onChange(group: CheckGroup): void
}): React.JSX.Element {
  const { group, index, others, onlineDevices, onChange } = props
  const ph = usePlaceholder()
  const setItems = (items: CheckPart[]): void => onChange({ ...group, items })

  return (
    <div className="group-children">
      {group.items.length === 0 && <div className="muted small">{ph('Empty. Use + Add below.', 'Empty')}</div>}
      {group.items.map((part, i) => {
        const move = {
          first: i === 0,
          last: i === group.items.length - 1,
          onMove: (d: -1 | 1) => setItems(swap(group.items, part.id, d))
        }
        const remove = (): void => setItems(group.items.filter((p) => p.id !== part.id))
        return part.kind === 'core' ? (
          <PartEditor
            key={part.id}
            core={part}
            onlineDevices={onlineDevices}
            move={move}
            onRemove={remove}
            onChange={(patch) => setItems(group.items.map((p) => (p.id === part.id ? { ...part, ...patch } : p)))}
          />
        ) : (
          <RefRow key={part.id} target={index.get(part.checkId)} index={index} move={move} onRemove={remove} />
        )
      })}
      <AddMenu group={group} index={index} others={others} onAdd={(part) => setItems([...group.items, part])} />
    </div>
  )
}

function AddMenu(props: { group: CheckGroup; index: CheckIndex; others: Check[]; onAdd(part: CheckPart): void }) {
  const { group, index, others, onAdd } = props
  const [menu, setMenu] = useState<'closed' | 'main' | 'existing'>('closed')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (menu === 'closed') return
    const close = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setMenu('closed')
    }
    document.addEventListener('mousedown', close, true)
    return () => document.removeEventListener('mousedown', close, true)
  }, [menu])

  const included = new Set(group.items.flatMap((p) => (p.kind === 'ref' ? [p.checkId] : [])))
  // Including a group that already contains this one would make a loop.
  const candidates = others.filter((c) => !included.has(c.id) && !reaches(c.id, group.id, index))

  const add = (part: CheckPart): void => {
    onAdd(part)
    setMenu('closed')
  }

  return (
    <div className="add-menu" ref={box}>
      <button onClick={() => setMenu((m) => (m === 'closed' ? 'main' : 'closed'))}>+ Add ▾</button>
      {menu === 'main' && (
        <div className="menu">
          <button onClick={() => add(newCore('checksum'))}>
            Checksum check <span className="muted small">core</span>
          </button>
          <button onClick={() => add(newCore('fileCount'))}>
            File count check <span className="muted small">core</span>
          </button>
          <button onClick={() => add(newCore('fileSize'))}>
            File size check <span className="muted small">core</span>
          </button>
          <button onClick={() => setMenu('existing')}>Existing check ▸</button>
        </div>
      )}
      {menu === 'existing' && (
        <div className="menu">
          <button className="muted small" onClick={() => setMenu('main')}>
            ◂ Back
          </button>
          {candidates.length === 0 && <div className="muted small menu-note">No other checks can be added here.</div>}
          {candidates.map((c) => (
            <button key={c.id} onClick={() => add({ kind: 'ref', id: newId(), checkId: c.id })}>
              {c.name}{' '}
              <span className="muted small">
                {c.kind === 'core' ? KIND_LABEL[c.type] : `${uniqueLeaves(leaves(c, index)).length} core`}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function RefRow(props: { target?: Check; index: CheckIndex; move: Move; onRemove(): void }) {
  const { target, index, move, onRemove } = props
  const summary = target ? describe(target, index) : ''
  return (
    <section className="panel ref-row">
      <div className="check-editor-head">
        <span className="badge group-badge">Check</span>
        <b>{target?.name ?? '(deleted check)'}</b>
        <span className="muted small ref-summary" title={summary}>
          {summary}
        </span>
        <div className="spacer" />
        <MoveButtons {...move} />
        <button className="danger" onClick={onRemove}>
          Remove
        </button>
      </div>
    </section>
  )
}

function PartEditor(props: {
  core: CoreCheck
  onlineDevices: DeviceConfig[]
  move: Move
  onRemove(): void
  onChange(patch: Partial<CoreCheck>): void
}): React.JSX.Element {
  const { core: c, onlineDevices, move, onRemove, onChange } = props
  const ph = usePlaceholder()
  return (
    <section className="panel check-editor">
      <div className="check-editor-head">
        <span className="badge">{KIND_LABEL[c.type]}</span>
        <input
          className="check-title"
          placeholder={ph('Name (optional)')}
          value={c.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <div className="spacer" />
        <MoveButtons {...move} />
        <button className="danger" onClick={onRemove}>
          Remove
        </button>
      </div>
      <CoreFields core={c} onlineDevices={onlineDevices} onChange={onChange} />
    </section>
  )
}

function CoreFields(props: {
  core: CoreCheck
  onlineDevices: DeviceConfig[]
  onChange(patch: Partial<CoreCheck>): void
}): React.JSX.Element {
  const { core: c, onlineDevices, onChange } = props
  const [probeDevice, setProbeDevice] = useState('')
  const [probing, setProbing] = useState(false)
  const [probeMsg, setProbeMsg] = useState('')
  const ph = usePlaceholder()

  const deviceId = onlineDevices.some((d) => d.id === probeDevice) ? probeDevice : onlineDevices[0]?.id

  const capture = async (): Promise<void> => {
    if (!deviceId) return
    setProbing(true)
    setProbeMsg('')
    try {
      const res = await api.probeCheck(deviceId, c)
      if (res.error) return setProbeMsg(res.error)
      if (c.type === 'checksum') onChange({ expectedHash: res.actual })
      else if (c.type === 'fileSize') onChange(sizeFromBytes(Number(res.actual), c.operator))
      else onChange({ expectedCount: Number(res.actual), operator: c.operator ?? 'eq' })
      setProbeMsg(`Captured from ${onlineDevices.find((d) => d.id === deviceId)?.name}.`)
    } finally {
      setProbing(false)
    }
  }

  return (
    <div className="form-grid wide core-fields">
      <label>{c.type === 'fileCount' ? 'Directory' : 'File or directory'}</label>
      <input
        className="mono"
        placeholder={ph(c.type === 'fileCount' ? '/opt/app/models' : '/opt/app/models/model.onnx')}
        value={c.path}
        onChange={(e) => onChange({ path: e.target.value })}
      />

      {c.type === 'checksum' ? (
        <>
          <label>Algorithm</label>
          <select
            value={c.algorithm ?? 'cksum'}
            onChange={(e) => onChange({ algorithm: e.target.value as CoreCheck['algorithm'], expectedHash: '' })}
          >
            <option value="cksum">byte cksum (fast; recommended)</option>
            <option value="md5">MD5</option>
            <option value="sha256">SHA-256 (slow)</option>
          </select>
          <label>Expected checksum</label>
          <input
            className="mono"
            placeholder={ph('paste it, or capture it from a known-good device below')}
            value={c.expectedHash ?? ''}
            onChange={(e) => onChange({ expectedHash: e.target.value.trim() })}
          />
        </>
      ) : (
        <>
          <label>File name pattern</label>
          <input
            className="mono"
            placeholder={ph('*.onnx  (empty = all files)', 'all files')}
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
          {c.type === 'fileSize' && (
            <Hint>
              <span />
              <span className="muted small">
                The pattern and subfolders only apply to a directory, where every matching file must have this size.
              </span>
            </Hint>
          )}
          <label>{c.type === 'fileSize' ? 'Expected size' : 'Expected count'}</label>
          <div className="row">
            <select
              value={c.operator ?? 'eq'}
              onChange={(e) => onChange({ operator: e.target.value as CoreCheck['operator'] })}
            >
              <option value="eq">exactly</option>
              <option value="gte">at least</option>
              <option value="lte">at most</option>
            </select>
            {c.type === 'fileSize' ? (
              <>
                <input
                  className="narrow"
                  type="number"
                  min={0}
                  step="any"
                  value={c.expectedSize ?? ''}
                  onChange={(e) => onChange({ expectedSize: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
                <select value={c.sizeUnit ?? 'B'} onChange={(e) => onChange({ sizeUnit: e.target.value as SizeUnit })}>
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <input
                  className="narrow"
                  type="number"
                  min={0}
                  value={c.expectedCount ?? ''}
                  onChange={(e) => onChange({ expectedCount: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
                <span className="muted">files</span>
              </>
            )}
          </div>
        </>
      )}

      <label>Run as root</label>
      <label className="inline">
        <input type="checkbox" checked={!!c.sudo} onChange={(e) => onChange({ sudo: e.target.checked || undefined })} />
        <Hint>
          <span className="muted small">use sudo with the device's stored password (for files the user can't read)</span>
        </Hint>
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
          {probing ? 'Reading…' : `Use its ${{ checksum: 'checksum', fileCount: 'count', fileSize: 'size' }[c.type]}`}
        </button>
        {probeMsg && <span className="muted small">{probeMsg}</span>}
      </div>
    </div>
  )
}
