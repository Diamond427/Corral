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
  ActionParam,
  AppConfig,
  Check,
  CheckGroup,
  CheckPart,
  CoreCheck,
  CoreType,
  DeviceConfig,
  DeviceStatus,
  JsFunction,
  SizeUnit
} from '../../shared/types'
import { paramProblem } from '../../shared/actionTree'
import { RESERVED_FUNCTION_PARAMS, callText, missingArg } from '../../shared/functionTree'
import { api } from './api'
import Fab from './Fab'
import { JsCodeFrame, TryIt } from './CustomActionDialog'
import FunctionArgs from './FunctionArgs'
import Modal from './Modal'
import { CheckTest } from './TestPanels'
import UsageHistoryView, { DialogTabs } from './UsageHistory'
import { Hint, usePlaceholder } from './verbose'

interface Props {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onSave(config: AppConfig): Promise<void>
}

type Kind = CoreType | 'group'
type Tab = 'edit' | 'code' | 'test' | 'history'

const trimParams = (params?: ActionParam[]): ActionParam[] | undefined =>
  params?.length ? params.map((p) => ({ ...p, name: p.name.trim() })) : undefined

const KIND_LABEL: Record<Kind, string> = { ...CORE_LABEL, group: 'Group' }
const UNITS = Object.keys(SIZE_UNITS) as SizeUnit[]

const newId = (): string => crypto.randomUUID()
const kindOf = (c: Check): Kind => (c.kind === 'core' ? c.type : 'group')
const isJs = (c: Check): boolean => c.kind === 'core' && (c.type === 'function' || c.type === 'script')

function newCore(type: CoreType, name = '', id = newId()): CoreCheck {
  const base = { kind: 'core' as const, id, name, path: '' }
  if (type === 'function') return { ...base, type, functionId: '', args: {} }
  if (type === 'script') return { ...base, type, code: '' }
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

function coreProblem(c: CoreCheck, label: string, functions: JsFunction[]): string | null {
  if (c.type === 'function') {
    const fn = functions.find((f) => f.id === c.functionId)
    if (!fn) return `${label}: choose a custom action.`
    const missing = missingArg(fn, c.args)
    return missing ? `${label}: enter ${missing}.` : null
  }
  if (c.type === 'script') {
    const problem = paramProblem(c.params ?? [], RESERVED_FUNCTION_PARAMS)
    if (problem) return `${label}: ${problem}`
    return c.code?.trim() ? null : `${label}: write the code.`
  }
  if (!c.path.trim()) return `${label}: enter a path.`
  if (c.type === 'checksum' && !c.expectedHash?.trim()) return `${label}: enter or capture the expected checksum.`
  if (c.type === 'fileCount' && c.expectedCount === undefined) return `${label}: enter the expected file count.`
  if (c.type === 'fileSize' && c.expectedSize === undefined) return `${label}: enter the expected size.`
  return null
}

function validate(check: Check, others: Check[], functions: JsFunction[]): string | null {
  const name = check.name.trim()
  if (!name) return 'Enter a name.'
  if (others.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) return `Another check is called "${name}".`
  if (check.kind === 'core') return coreProblem(check, name, functions)
  if (check.items.length === 0) return 'Add a checksum, file count, file size, custom action or custom check, or an existing check.'
  for (const p of check.items) {
    const problem = p.kind === 'core' ? coreProblem(p, coreLabel(p), functions) : null
    if (problem) return problem
  }
  return null
}

function coreSummary(c: CoreCheck, functions: JsFunction[]): string {
  if (c.type === 'function') return callText(functions.find((f) => f.id === c.functionId), c.args)
  if (c.type === 'script') {
    const lines = (c.code ?? '').split('\n').filter((l) => l.trim()).length
    const values = (c.params ?? []).map((p) => `${p.name}=${JSON.stringify(p.default ?? '')}`)
    return [`JavaScript · ${lines} line${lines === 1 ? '' : 's'}`, ...(values.length ? [values.join(', ')] : [])].join(' · ')
  }
  const root = c.sudo ? ' · as root' : ''
  if (c.type === 'checksum') return `${c.path} · ${c.algorithm ?? 'cksum'}${root}`
  const where = `${c.path}${c.pattern ? `/${c.pattern}` : ''}${c.recursive ? ' (with subfolders)' : ''}`
  const sign = OPERATOR_SIGN[c.operator ?? 'eq']
  if (c.type === 'fileSize') return `${where} ${sign} ${c.expectedSize ?? '?'} ${c.sizeUnit ?? 'B'}${root}`
  return `${where} ${sign} ${c.expectedCount ?? '?'} files${root}`
}

export function describe(check: Check, index: CheckIndex, functions: JsFunction[]): string {
  if (check.kind === 'core') return coreSummary(check, functions)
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

  const addDialog = dialog && (
    <CheckDialog
      config={config}
      statuses={statuses}
      check={dialog.check}
      onSave={onSave}
      onClose={() => setDialog(null)}
    />
  )

  if (config.checks.length === 0) {
    return (
      <div className="empty">
        <h2>No checks yet</h2>
        <Hint>
          <p>Press the + button to add your first check.</p>
        </Hint>
        {addDialog}
        <Fab label="Add a check" onClick={() => setDialog({})} />
      </div>
    )
  }

  return (
    <div className="settings">
      <div className="settings-bar">
        <h2>Checks</h2>
      </div>

      <Hint>
        <p className="muted small">
          A check is a <b>checksum</b>, <b>file count</b> or <b>file size</b> check, a <b>custom check</b> (your own
          JavaScript that returns true or false), a <b>custom action</b> from the Actions page, or a <b>group</b> of
          them and other existing checks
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

      <div className="item-list">
        {config.checks.map((check) => {
          const usedBy = usedByText(check.id, config)
          const summary = describe(check, index, config.functions)
          return (
            <div
              key={check.id}
              className={`panel item-row ${check.kind === 'group' ? 'check-group' : ''}`}
              title="Double-click to edit"
              onDoubleClick={() => setDialog({ check })}
            >
              <span
                className={`badge ${check.kind === 'group' ? 'group-badge' : isJs(check) ? 'function-badge' : ''}`}
              >
                {KIND_LABEL[kindOf(check)]}
              </span>
              {check.common && <span className="badge common-badge">Common</span>}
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

      {addDialog}

      <Fab label="Add a check" onClick={() => setDialog({})} />
    </div>
  )
}

export function CheckDialog(props: {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** Omit to add a new check. */
  check?: Check
  onSave(config: AppConfig): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const { config, statuses, onSave, onClose } = props
  const [original, setOriginal] = useState(props.check)
  const [initial, setInitial] = useState<Check>(() => original ?? newCheck('checksum', '', newId()))
  const [draft, setDraft] = useState<Check>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [chosenTab, setTab] = useState<Tab>('edit')
  const nameRef = useRef<HTMLInputElement>(null)
  const ph = usePlaceholder()

  useEffect(() => nameRef.current?.focus(), [])

  const others = config.checks.filter((c) => c.id !== draft.id)
  const index = indexChecks([...others, draft])
  const onlineDevices = config.devices.filter((d) => statuses[d.id]?.state === 'online')
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const kind = kindOf(draft)
  const script = draft.kind === 'core' && draft.type === 'script' ? draft : null
  const tab = !script && chosenTab === 'code' ? 'edit' : chosenTab
  const tabs: [Tab, string][] = [
    ...(script
      ? ([
          ['edit', 'General'],
          ['code', 'Code'],
          ['test', 'Test']
        ] as [Tab, string][])
      : ([
          ['edit', 'Edit'],
          ['test', 'Test']
        ] as [Tab, string][])),
    ...(original ? ([['history', 'History']] as [Tab, string][]) : [])
  ]
  // The name doesn't matter for a test run.
  const testProblem = script ? null : validate({ ...draft, name: draft.name.trim() || 'This check' }, [], config.functions)
  const paramNames = (script?.params ?? []).map((p) => p.name.trim()).filter(Boolean)

  const update = (next: Check): void => {
    setDraft(next)
    setError('')
  }
  const close = (): void => {
    if (!dirty || confirm('Discard your changes?')) onClose()
  }

  /** With `kept`, the dialog stays open showing that saved check. */
  const commit = async (next: AppConfig, kept?: Check): Promise<void> => {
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
    const problem = validate(draft, others, config.functions)
    if (problem) {
      setError(problem)
      setTab(script && /write the code/.test(problem) ? 'code' : 'edit')
      return
    }
    const next: Check = script
      ? { ...script, name: script.name.trim(), params: trimParams(script.params) }
      : { ...draft, name: draft.name.trim() }
    const checks = original ? config.checks.map((c) => (c.id === original.id ? next : c)) : [...config.checks, next]
    void commit({ ...config, checks }, keepOpen ? next : undefined)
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
      className={`check-dialog ${script ? 'code-dialog' : ''}`}
      title={original ? `Edit ${original.name}` : 'Add a check'}
      onClose={close}
      onSave={() => save(true)}
      head={<DialogTabs value={tab} onChange={setTab} tabs={tabs} />}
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
          <button className="primary" disabled={saving || (!!original && !dirty)} onClick={() => save()}>
            {saving ? 'Saving…' : original ? 'Save' : 'Add check'}
          </button>
        </>
      }
    >
      {original && tab === 'history' && <UsageHistoryView kind="check" id={original.id} config={config} />}
      {/* Panels stay mounted behind the other tabs so the code editor keeps its undo history. */}
      {script && (
        <>
          <div className="tab-panel code-tab" hidden={tab !== 'code'}>
            <JsCodeFrame
              check
              params={paramNames}
              height="fill"
              value={script.code ?? ''}
              placeholder={ph(SCRIPT_EXAMPLE, '')}
              onChange={(code) => update({ ...script, code })}
            />
          </div>
          <div className="tab-panel" hidden={tab !== 'test'}>
            <TryIt online={onlineDevices} fn={scriptFn(script)} strict />
          </div>
        </>
      )}
      {!script && (
        <div className="tab-panel" hidden={tab !== 'test'}>
          <CheckTest check={draft} others={others} online={onlineDevices} problem={testProblem} />
        </div>
      )}
      <div className="tab-panel" hidden={tab !== 'edit'}>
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
            <select
              value={kind}
              onChange={(e) =>
                update({
                  ...newCheck(e.target.value as Kind, draft.name, draft.id),
                  fixActionId: draft.fixActionId,
                  common: draft.common
                })
              }
            >
              <option value="checksum">Checksum check</option>
              <option value="fileCount">File count check</option>
              <option value="fileSize">File size check</option>
              <option value="script">Custom check (JavaScript)</option>
              <option value="function">Custom action</option>
              <option value="group">Group of checks</option>
            </select>
          )}
          <label>Common</label>
          <label className="inline">
            <input
              type="checkbox"
              checked={!!draft.common}
              onChange={(e) => update({ ...draft, common: e.target.checked || undefined })}
            />
            <Hint>
              <span className="muted small">show on every device, even without a program</span>
            </Hint>
          </label>
          <label>Fix with</label>
          <div className="row">
            <select
              value={draft.fixActionId ?? ''}
              onChange={(e) => update({ ...draft, fixActionId: e.target.value || undefined })}
            >
              <option value="">No fix</option>
              {config.actions.length > 0 && (
                <optgroup label="Actions">
                  {config.actions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {config.functions.length > 0 && (
                <optgroup label="Custom actions">
                  {config.functions.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <Hint>
              <span className="muted small">offered as a Fix button when this check fails; it runs only when you press it</span>
            </Hint>
          </div>
        </div>

        {script ? (
          <CheckParams params={script.params ?? []} onChange={(params) => update({ ...script, params })} />
        ) : draft.kind === 'core' ? (
          <CoreFields
            core={draft}
            functions={config.functions}
            onlineDevices={onlineDevices}
            onChange={(patch) => update({ ...draft, ...patch })}
          />
        ) : (
          <GroupEditor
            group={draft}
            index={index}
            others={others}
            functions={config.functions}
            onlineDevices={onlineDevices}
            onChange={update}
          />
        )}
      </div>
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
  functions: JsFunction[]
  onlineDevices: DeviceConfig[]
  onChange(group: CheckGroup): void
}): React.JSX.Element {
  const { group, index, others, functions, onlineDevices, onChange } = props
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
            functions={functions}
            onlineDevices={onlineDevices}
            move={move}
            onRemove={remove}
            onChange={(patch) => setItems(group.items.map((p) => (p.id === part.id ? { ...part, ...patch } : p)))}
          />
        ) : (
          <RefRow key={part.id} target={index.get(part.checkId)} index={index} functions={functions} move={move} onRemove={remove} />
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
          <button onClick={() => add(newCore('script'))}>
            Custom check <span className="muted small">JavaScript</span>
          </button>
          <button onClick={() => add(newCore('function'))}>
            Custom action check <span className="muted small">core</span>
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

function RefRow(props: { target?: Check; index: CheckIndex; functions: JsFunction[]; move: Move; onRemove(): void }) {
  const { target, index, functions, move, onRemove } = props
  const summary = target ? describe(target, index, functions) : ''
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
  functions: JsFunction[]
  onlineDevices: DeviceConfig[]
  move: Move
  onRemove(): void
  onChange(patch: Partial<CoreCheck>): void
}): React.JSX.Element {
  const { core: c, functions, onlineDevices, move, onRemove, onChange } = props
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
      <CoreFields core={c} functions={functions} onlineDevices={onlineDevices} onChange={onChange} />
    </section>
  )
}

function CoreFields(props: {
  core: CoreCheck
  functions: JsFunction[]
  onlineDevices: DeviceConfig[]
  onChange(patch: Partial<CoreCheck>): void
}): React.JSX.Element {
  if (props.core.type === 'function') return <FunctionFields {...props} />
  if (props.core.type === 'script') return <ScriptFields {...props} />
  return <MeasureFields {...props} />
}

const SCRIPT_EXAMPLE = `// Passes when the service is running.
const state = await device.exec('systemctl is-active nvargus-daemon')
return state.stdout.trim() === 'active'`

/** How a custom check runs: as a nameless function whose parameters default to their set values. */
const scriptFn = (c: CoreCheck): JsFunction => ({ id: c.id, name: c.name || 'Custom check', code: c.code ?? '', params: c.params })

/** A custom check inside a group: parameters, a smaller editor and its own test run. */
function ScriptFields(props: { core: CoreCheck; onlineDevices: DeviceConfig[]; onChange(patch: Partial<CoreCheck>): void }): React.JSX.Element {
  const { core: c, onlineDevices, onChange } = props
  const ph = usePlaceholder()
  const names = (c.params ?? []).map((p) => p.name.trim()).filter(Boolean)
  return (
    <div className="script-fields">
      <CheckParams params={c.params ?? []} onChange={(params) => onChange({ params })} />
      <JsCodeFrame
        check
        params={names}
        height={180}
        value={c.code ?? ''}
        placeholder={ph(SCRIPT_EXAMPLE, '')}
        onChange={(code) => onChange({ code })}
      />
      <TryIt online={onlineDevices} fn={scriptFn(c)} strict />
    </div>
  )
}

/** A custom check's parameters: a name the code uses as a variable, and the value it holds. */
function CheckParams(props: { params: ActionParam[]; onChange(params: ActionParam[]): void }): React.JSX.Element {
  const { params, onChange } = props
  const ph = usePlaceholder()
  const set = (id: string, patch: Partial<ActionParam>): void => onChange(params.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  return (
    <div className="check-params">
      <h4 className="dialog-section">Parameters</h4>
      <Hint>
        <p className="muted small">
          Values the code uses as variables, so they can be changed here without editing the code (for example a path or
          a minimum size). Each one holds text: <code>Number(minSize)</code> turns it into a number. The Test tab can try
          other values.
        </p>
      </Hint>
      {params.length > 0 && (
        <table className="table params-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Value</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {params.map((p) => (
              <tr key={p.id}>
                <td>
                  <input
                    className="mono"
                    placeholder={ph('path', 'name')}
                    value={p.name}
                    onChange={(e) => set(p.id, { name: e.target.value.replace(/[{}\s]/g, '') })}
                  />
                </td>
                <td className="wide">
                  <input
                    className="mono"
                    placeholder={ph('e.g. /opt/app/models')}
                    value={p.default ?? ''}
                    onChange={(e) => set(p.id, { default: e.target.value || undefined })}
                  />
                </td>
                <td>
                  <button className="danger" onClick={() => onChange(params.filter((x) => x.id !== p.id))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button onClick={() => onChange([...params, { id: newId(), name: '', label: '' }])}>+ Add parameter</button>
    </div>
  )
}

function FunctionFields(props: { core: CoreCheck; functions: JsFunction[]; onChange(patch: Partial<CoreCheck>): void }): React.JSX.Element {
  const { core: c, functions, onChange } = props
  return (
    <div className="form-grid wide core-fields">
      <FunctionArgs
        functions={functions}
        functionId={c.functionId ?? ''}
        args={c.args ?? {}}
        onChange={(patch) => {
          const fn = functions.find((f) => f.id === patch.functionId)
          // Inside a group the name is optional; the custom action's name reads better than "Custom action check".
          onChange({ ...patch, ...(fn && !c.name.trim() ? { name: fn.name } : {}) })
        }}
      />
      <Hint>
        <span />
        <span className="muted small">
          Passes unless the custom action throws or returns false. A returned text or number is shown as the result.
        </span>
      </Hint>
    </div>
  )
}

function MeasureFields(props: {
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
          {probing ? 'Reading…' : `Use its ${{ checksum: 'checksum', fileCount: 'count', fileSize: 'size', function: 'value', script: 'value' }[c.type]}`}
        </button>
        {probeMsg && <span className="muted small">{probeMsg}</span>}
      </div>
    </div>
  )
}
