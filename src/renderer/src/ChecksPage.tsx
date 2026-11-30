import { useEffect, useMemo, useRef, useState } from 'react'
import {
  cloneCheck,
  coreLabel,
  exportChecks,
  indexChecks,
  leaves,
  mergeImported,
  parseChecksFile,
  reaches,
  uniqueLeaves,
  uniqueName,
  usersOf,
  type CheckIndex
} from '../../shared/checkTree'
import type { AppConfig, Check, CheckPart, CoreCheck, CoreType, DeviceConfig, DeviceStatus } from '../../shared/types'
import { api } from './api'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
}

const newId = (): string => crypto.randomUUID()

function newCore(type: CoreType): CoreCheck {
  const base = { kind: 'core' as const, id: newId(), name: '', path: '' }
  return type === 'checksum'
    ? { ...base, type, algorithm: 'cksum', expectedHash: '' }
    : { ...base, type, pattern: '', recursive: false, operator: 'eq', expectedCount: undefined }
}

function validate(checks: Check[]): string | null {
  const names = new Set<string>()
  for (const c of checks) {
    const name = c.name.trim()
    if (!name) return 'Every check needs a name.'
    if (names.has(name.toLowerCase())) return `Two checks are called "${name}".`
    names.add(name.toLowerCase())
    if (c.items.length === 0) return `${name}: add a checksum check, a file count check or an existing check.`
    for (const p of c.items) {
      if (p.kind !== 'core') continue
      const label = `${name} › ${coreLabel(p)}`
      if (!p.path.trim()) return `${label}: enter a path.`
      if (p.type === 'checksum' && !p.expectedHash?.trim()) return `${label}: enter or capture the expected checksum.`
      if (p.type === 'fileCount' && p.expectedCount === undefined) return `${label}: enter the expected file count.`
    }
  }
  return null
}

interface Ctx {
  checks: Check[]
  index: CheckIndex
  programs: AppConfig['programs']
  onlineDevices: DeviceConfig[]
  updateCheck(id: string, patch: Partial<Check>): void
  updatePart(checkId: string, partId: string, patch: Partial<CoreCheck>): void
  addPart(checkId: string, part: CheckPart): void
  removePart(checkId: string, partId: string): void
  movePart(checkId: string, partId: string, delta: -1 | 1): void
  moveCheck(id: string, delta: -1 | 1): void
  removeCheck(id: string): void
  duplicate(check: Check): void
  exportCheck(check: Check): void
}

export default function ChecksPage({ config, statuses, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<Check[]>(config.checks)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)

  useEffect(() => setDraft(config.checks), [config.checks])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config.checks)
  const index = useMemo(() => indexChecks(draft), [draft])

  const mapCheck = (id: string, fn: (c: Check) => Check): void =>
    setDraft((l) => l.map((c) => (c.id === id ? fn(c) : c)))

  const exportToFile = async (rootIds: string[], fileName: string): Promise<void> => {
    if (await api.saveJsonFile(fileName, exportChecks(rootIds, draft)))
      setMessage({ kind: 'ok', text: `Exported ${fileName}.` })
  }

  const ctx: Ctx = {
    checks: draft,
    index,
    programs: config.programs,
    onlineDevices: config.devices.filter((d) => statuses[d.id]?.state === 'online'),
    updateCheck: (id, patch) => mapCheck(id, (c) => ({ ...c, ...patch })),
    updatePart: (checkId, partId, patch) =>
      mapCheck(checkId, (c) => ({
        ...c,
        items: c.items.map((p) => (p.id === partId && p.kind === 'core' ? { ...p, ...patch } : p))
      })),
    addPart: (checkId, part) => mapCheck(checkId, (c) => ({ ...c, items: [...c.items, part] })),
    removePart: (checkId, partId) => mapCheck(checkId, (c) => ({ ...c, items: c.items.filter((p) => p.id !== partId) })),
    movePart: (checkId, partId, delta) => mapCheck(checkId, (c) => ({ ...c, items: swap(c.items, partId, delta) })),
    moveCheck: (id, delta) => setDraft((l) => swap(l, id, delta)),
    removeCheck: (id) =>
      setDraft((l) =>
        l
          .filter((c) => c.id !== id)
          .map((c) => ({ ...c, items: c.items.filter((p) => p.kind !== 'ref' || p.checkId !== id) }))
      ),
    duplicate: (check) => {
      const copy = cloneCheck(check, uniqueName(`${check.name} (copy)`, draft.map((c) => c.name)))
      const i = draft.findIndex((c) => c.id === check.id)
      setDraft([...draft.slice(0, i + 1), copy, ...draft.slice(i + 1)])
      setFocusId(copy.id)
    },
    exportCheck: (check) => void exportToFile([check.id], `${check.name || 'check'}.json`)
  }

  const addCheck = (): void => {
    const check: Check = { id: newId(), name: uniqueName('New check', draft.map((c) => c.name)), items: [] }
    setDraft((l) => [...l, check])
    setFocusId(check.id)
  }

  const importFromFile = async (): Promise<void> => {
    const text = await api.openJsonFile()
    if (text === null) return
    try {
      const merged = mergeImported(draft, parseChecksFile(text))
      setDraft(merged.checks)
      const reused = merged.reused > 0 ? ` (${merged.reused} already here, reused)` : ''
      setMessage({ kind: 'ok', text: `Imported ${merged.added} check(s)${reused}. Press Save to keep them.` })
    } catch (err) {
      setMessage({ kind: 'error', text: `Import failed: ${(err as Error).message}` })
    }
  }

  const save = async (): Promise<void> => {
    const problem = validate(draft)
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    try {
      const ids = new Set(draft.map((c) => c.id))
      const programs = config.programs.map((p) => ({ ...p, checkIds: p.checkIds.filter((id) => ids.has(id)) }))
      await onSave({ ...config, checks: draft.map((c) => ({ ...c, name: c.name.trim() })), programs })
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
        <button onClick={addCheck}>+ New check</button>
        <button onClick={() => void importFromFile()}>Import…</button>
        <button
          disabled={draft.length === 0}
          onClick={() => void exportToFile(draft.map((c) => c.id), 'all-checks.json')}
        >
          Export all…
        </button>
        <button disabled={!dirty || saving} onClick={() => setDraft(config.checks)}>
          Revert
        </button>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      <p className="muted small">
        A check is made of <b>core checks</b> (checksum, file count) and other <b>existing checks</b>, and passes when
        everything inside passes. Add checks to programs on the Programs page. Checks only run when you press{' '}
        <b>Run checks</b>. Use absolute paths such as <code>/opt/app/models/model.onnx</code>.
      </p>

      {draft.length === 0 && <div className="panel muted">No checks yet. Press "+ New check".</div>}

      {draft.map((check, i) => (
        <CheckPanel
          key={check.id}
          check={check}
          ctx={ctx}
          first={i === 0}
          last={i === draft.length - 1}
          focus={focusId === check.id}
        />
      ))}
    </div>
  )
}

function swap<T extends { id: string }>(list: T[], id: string, delta: -1 | 1): T[] {
  const i = list.findIndex((x) => x.id === id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= list.length) return list
  const next = [...list]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

function MoveButtons(props: { first: boolean; last: boolean; onMove(delta: -1 | 1): void }): React.JSX.Element {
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

function CheckPanel(props: { check: Check; ctx: Ctx; first: boolean; last: boolean; focus: boolean }) {
  const { check, ctx, first, last, focus } = props
  const [open, setOpen] = useState(true)
  const ref = useRef<HTMLElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!focus) return
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    nameRef.current?.select()
  }, [focus])

  const cores = uniqueLeaves(leaves(check, ctx.index)).length
  const users = usersOf(check.id, ctx.checks, ctx.programs)
  const usedBy = [...users.programs.map((p) => `program ${p.name}`), ...users.checks.map((c) => c.name)]

  const remove = (): void => {
    const warn =
      usedBy.length > 0
        ? `"${check.name}" is used by ${usedBy.join(', ')}. Remove it from there too?`
        : `Remove "${check.name}"?`
    if (check.items.length === 0 && usedBy.length === 0) ctx.removeCheck(check.id)
    else if (confirm(warn)) ctx.removeCheck(check.id)
  }

  return (
    <section ref={ref} className="panel check-group">
      <div className="check-editor-head">
        <button className="twisty" onClick={() => setOpen((o) => !o)} title={open ? 'Collapse' : 'Expand'}>
          {open ? '▾' : '▸'}
        </button>
        <input
          ref={nameRef}
          className="check-title"
          placeholder="Check name, e.g. Model files"
          value={check.name}
          onChange={(e) => ctx.updateCheck(check.id, { name: e.target.value })}
        />
        <span className="muted small">{cores} core check(s)</span>
        <span className="muted small used-by" title={usedBy.join(', ')}>
          {usedBy.length > 0 ? `Used by ${usedBy.join(', ')}` : 'Not used yet'}
        </span>
        <div className="spacer" />
        <MoveButtons first={first} last={last} onMove={(d) => ctx.moveCheck(check.id, d)} />
        <button onClick={() => ctx.exportCheck(check)}>Export…</button>
        <button onClick={() => ctx.duplicate(check)}>Duplicate</button>
        <button className="danger" onClick={remove}>
          Remove
        </button>
      </div>

      {open && (
        <div className="group-children">
          {check.items.length === 0 && <div className="muted small">Empty. Use + Add below.</div>}
          {check.items.map((part, i) => {
            const move = {
              first: i === 0,
              last: i === check.items.length - 1,
              onMove: (d: -1 | 1) => ctx.movePart(check.id, part.id, d)
            }
            return part.kind === 'core' ? (
              <CoreEditor key={part.id} core={part} checkId={check.id} ctx={ctx} move={move} />
            ) : (
              <RefRow key={part.id} checkId={check.id} partId={part.id} target={ctx.index.get(part.checkId)} ctx={ctx} move={move} />
            )
          })}
          <AddMenu check={check} ctx={ctx} />
        </div>
      )}
    </section>
  )
}

function AddMenu(props: { check: Check; ctx: Ctx }): React.JSX.Element {
  const { check, ctx } = props
  const [menu, setMenu] = useState<'closed' | 'main' | 'existing'>('closed')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (menu === 'closed') return
    const close = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setMenu('closed')
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menu])

  const included = new Set(check.items.flatMap((p) => (p.kind === 'ref' ? [p.checkId] : [])))
  // Including a check that already contains this one would make a loop.
  const candidates = ctx.checks.filter((c) => !included.has(c.id) && !reaches(c.id, check.id, ctx.index))

  const add = (part: CheckPart): void => {
    ctx.addPart(check.id, part)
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
              {c.name} <span className="muted small">{uniqueLeaves(leaves(c, ctx.index)).length} core</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

interface Move {
  first: boolean
  last: boolean
  onMove(delta: -1 | 1): void
}

function RefRow(props: { checkId: string; partId: string; target?: Check; ctx: Ctx; move: Move }) {
  const { checkId, partId, target, ctx, move } = props
  const cores = target ? uniqueLeaves(leaves(target, ctx.index)) : []
  return (
    <section className="panel ref-row">
      <div className="check-editor-head">
        <span className="badge group-badge">Check</span>
        <b>{target?.name ?? '(deleted check)'}</b>
        <span className="muted small ref-summary" title={cores.map((l) => coreLabel(l.core)).join('\n')}>
          {cores.length} core check(s): {cores.map((l) => coreLabel(l.core)).join(', ')}
        </span>
        <div className="spacer" />
        <MoveButtons {...move} />
        <button className="danger" onClick={() => ctx.removePart(checkId, partId)}>
          Remove
        </button>
      </div>
    </section>
  )
}

function CoreEditor(props: { core: CoreCheck; checkId: string; ctx: Ctx; move: Move }): React.JSX.Element {
  const { core: c, checkId, ctx, move } = props
  const onChange = (patch: Partial<CoreCheck>): void => ctx.updatePart(checkId, c.id, patch)
  const [probeDevice, setProbeDevice] = useState('')
  const [probing, setProbing] = useState(false)
  const [probeMsg, setProbeMsg] = useState('')

  const deviceId = ctx.onlineDevices.some((d) => d.id === probeDevice) ? probeDevice : ctx.onlineDevices[0]?.id

  const capture = async (): Promise<void> => {
    if (!deviceId) return
    setProbing(true)
    setProbeMsg('')
    try {
      const res = await api.probeCheck(deviceId, c)
      if (res.error) return setProbeMsg(res.error)
      if (c.type === 'checksum') onChange({ expectedHash: res.actual })
      else onChange({ expectedCount: Number(res.actual), operator: c.operator ?? 'eq' })
      setProbeMsg(`Captured from ${ctx.onlineDevices.find((d) => d.id === deviceId)?.name}.`)
    } finally {
      setProbing(false)
    }
  }

  return (
    <section className="panel check-editor">
      <div className="check-editor-head">
        <span className="badge">{c.type === 'checksum' ? 'Checksum' : 'File count'}</span>
        <input
          className="check-title"
          placeholder="Name (optional)"
          value={c.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <div className="spacer" />
        <MoveButtons {...move} />
        <button className="danger" onClick={() => ctx.removePart(checkId, c.id)}>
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
              value={c.algorithm ?? 'cksum'}
              onChange={(e) => onChange({ algorithm: e.target.value as CoreCheck['algorithm'], expectedHash: '' })}
            >
              <option value="cksum">cksum: CRC32 + size (fastest, built into Ubuntu)</option>
              <option value="md5">MD5</option>
              <option value="sha256">SHA-256 (slowest)</option>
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
                onChange={(e) => onChange({ operator: e.target.value as CoreCheck['operator'] })}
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

        <label>Run as root</label>
        <label className="inline">
          <input type="checkbox" checked={!!c.sudo} onChange={(e) => onChange({ sudo: e.target.checked || undefined })} />
          <span className="muted small">use sudo with the device's stored password (for files the user can't read)</span>
        </label>

        <label>Capture expected</label>
        <div className="row">
          <select
            value={deviceId ?? ''}
            disabled={ctx.onlineDevices.length === 0}
            onChange={(e) => setProbeDevice(e.target.value)}
          >
            {ctx.onlineDevices.length === 0 && <option value="">no device online</option>}
            {ctx.onlineDevices.map((d) => (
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
