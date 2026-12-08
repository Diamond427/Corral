import { useEffect, useRef, useState } from 'react'
import { actionParams, paramsText } from '../../shared/actionTree'
import { programOf } from '../../shared/checkTree'
import { programActions } from '../../shared/functionTree'
import {
  cellKey,
  type Action,
  type AppConfig,
  type Campaign,
  type CampaignCell,
  type CampaignColumn,
  type CampaignTable,
  type Check,
  type DeviceConfig,
  type DeviceStatus
} from '../../shared/types'
import { api, errorText } from './api'
import { campaignSummary, count, selectedCampaign, visible } from './campaignState'
import Fab from './Fab'
import { FixIcon, PlayIcon, RedoIcon } from './icons'
import Modal from './Modal'
import RunParamsDialog from './RunParamsDialog'
import { Hint } from './verbose'

type CellRef = { deviceId: string; columnId: string }

const CELL_ICON: Record<CampaignCell['state'], string> = {
  queued: '○',
  running: '…',
  pass: '✓',
  fail: '✗',
  error: '!',
  stopped: '–',
  skipped: '–'
}

const busyState = (cell?: CampaignCell): boolean => cell?.state === 'queued' || cell?.state === 'running'
const time = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function cellText(cell: CampaignCell): string {
  if (cell.state === 'queued') return 'Queued'
  if (cell.state === 'running') return cell.message ?? 'Running…'
  if (cell.state === 'pass') return cell.message ? cell.message : `Done ${time(cell.at)}`
  if (cell.state === 'stopped') return 'Stopped'
  if (cell.state === 'skipped') return 'Skipped'
  return cell.message ?? (cell.state === 'fail' ? 'Failed' : 'Error')
}

function cellTitle(cell: CampaignCell): string {
  const when = `${new Date(cell.at).toLocaleString()}${cell.tookMs !== undefined ? ` · ${(cell.tookMs / 1000).toFixed(1)}s` : ''}`
  return [cell.message, busyState(cell) ? undefined : when].filter(Boolean).join('\n')
}

const MENU_W = 280
const MENU_H = 360

/**
 * A button that opens a small menu next to it; closes on a click outside, scrolling or after a choice. The menu is
 * fixed-positioned so the table's scroll box doesn't cut it off.
 */
function MenuButton(props: { label: string; children(close: () => void): React.ReactNode }): React.JSX.Element {
  const [pos, setPos] = useState<React.CSSProperties | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pos) return
    const outside = (e: Event): void => {
      if (!box.current?.contains(e.target as Node)) setPos(null)
    }
    const close = (): void => setPos(null)
    document.addEventListener('mousedown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
    }
  }, [pos])
  const toggle = (e: React.MouseEvent<HTMLButtonElement>): void => {
    if (pos) return setPos(null)
    const r = e.currentTarget.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, window.innerWidth - MENU_W - 8))
    const below = window.innerHeight - r.bottom - 8
    setPos(
      below >= Math.min(MENU_H, r.top - 8)
        ? { left, top: r.bottom + 4, maxHeight: Math.min(MENU_H, below - 4) }
        : { left, bottom: window.innerHeight - r.top + 4, maxHeight: Math.min(MENU_H, r.top - 12) }
    )
  }
  return (
    <div className="add-menu campaign-menu" ref={box}>
      <button onClick={toggle}>{props.label}</button>
      {pos && (
        <div className="menu" style={pos}>
          {props.children(() => setPos(null))}
        </div>
      )}
    </div>
  )
}

/** A name for a new or renamed campaign, table or text column. */
function NameDialog(props: {
  title: string
  initial: string
  placeholder: string
  /** Names already used (compared ignoring case), and the message for one of them. */
  taken?: string[]
  takenText?(name: string): string
  okLabel?: string
  onSave(name: string): void
  onClose(): void
}) {
  const [name, setName] = useState(props.initial)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const save = (): void => {
    const n = name.trim()
    if (!n) return setError('Enter a name.')
    if (props.taken?.some((t) => t.toLowerCase() === n.toLowerCase()))
      return setError(props.takenText?.(n) ?? `"${n}" is taken.`)
    props.onSave(n)
  }
  return (
    <Modal
      className="compact"
      title={props.title}
      onClose={props.onClose}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          <div className="spacer" />
          <button onClick={props.onClose}>Cancel</button>
          <button className="primary" onClick={save}>
            {props.okLabel ?? 'Save'}
          </button>
        </>
      }
    >
      <form
        className="form-grid wide"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label>Name</label>
        <input
          ref={input}
          placeholder={props.placeholder}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
        />
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

type Naming =
  | { kind: 'campaign'; rename: boolean }
  | { kind: 'table'; tableId?: string }
  | { kind: 'column'; tableId: string; columnId?: string }

type Asking =
  { kind: 'column'; tableId: string; action: Action } | { kind: 'fix'; tableId: string; cell: CellRef; action: Action }

export default function CampaignsPage(props: {
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  /** null while loading. */
  campaigns: Campaign[] | null
  setCampaigns(list: Campaign[]): void
  selectedId: string
  onSelect(id: string): void
}): React.JSX.Element {
  const { config, statuses, campaigns, setCampaigns, onSelect: select } = props
  const [naming, setNaming] = useState<Naming | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)

  if (!campaigns) return <div className="settings" />

  const campaign = selectedCampaign(campaigns, props.selectedId)!

  const store = async (next: Campaign[]): Promise<void> => {
    setCampaigns(next)
    try {
      setCampaigns(await api.saveCampaigns(next))
    } catch (err) {
      alert(errorText(err))
      setCampaigns(await api.getCampaigns())
    }
  }
  const update = (patch: Partial<Campaign>): Promise<void> =>
    store(campaigns.map((c) => (c.id === campaign.id ? { ...c, ...patch } : c)))
  const updateTable = (tableId: string, patch: Partial<CampaignTable>): Promise<void> =>
    update({ tables: campaign.tables.map((t) => (t.id === tableId ? { ...t, ...patch } : t)) })
  const newTable = (name: string): CampaignTable => ({
    id: crypto.randomUUID(),
    name,
    deviceIds: [],
    columns: [],
    cells: {},
    values: {}
  })
  const addColumn = (tableId: string, column: Omit<CampaignColumn, 'id'>): void => {
    const table = campaign.tables.find((t) => t.id === tableId)
    if (table) void updateTable(tableId, { columns: [...table.columns, { id: crypto.randomUUID(), ...column }] })
  }
  const runFix = (tableId: string, cell: CellRef, params?: Record<string, string>): void =>
    void api
      .fixCampaignCell({ campaignId: campaign.id, tableId, cells: [cell] }, params)
      .catch((err) => alert(errorText(err)))

  const head = (
    <div className="settings-bar">
      <h2>Campaigns</h2>
    </div>
  )

  const dialogs = (
    <>
      {naming?.kind === 'campaign' && (
        <NameDialog
          title={naming.rename ? `Rename ${campaign.name}` : 'New campaign'}
          initial={naming.rename ? campaign.name : ''}
          placeholder="e.g. Update to 2.4"
          taken={campaigns.filter((c) => !naming.rename || c.id !== campaign.id).map((c) => c.name)}
          takenText={(n) => `Another campaign is called "${n}".`}
          onClose={() => setNaming(null)}
          onSave={(name) => {
            setNaming(null)
            if (naming.rename) return void update({ name })
            const id = crypto.randomUUID()
            select(id)
            void store([...campaigns, { id, name, tables: [newTable('Table 1')] }])
          }}
        />
      )}
      {naming?.kind === 'table' && (
        <NameDialog
          title={naming.tableId ? 'Rename table' : 'New table'}
          initial={
            naming.tableId
              ? (campaign.tables.find((t) => t.id === naming.tableId)?.name ?? '')
              : `Table ${campaign.tables.length + 1}`
          }
          placeholder="e.g. Line 2"
          okLabel={naming.tableId ? 'Save' : 'Add table'}
          onClose={() => setNaming(null)}
          onSave={(name) => {
            setNaming(null)
            if (naming.tableId) return void updateTable(naming.tableId, { name })
            void update({ tables: [...campaign.tables, newTable(name)] })
          }}
        />
      )}
      {naming?.kind === 'column' && (
        <NameDialog
          title={naming.columnId ? 'Rename text column' : 'New text column'}
          initial={
            campaign.tables.find((t) => t.id === naming.tableId)?.columns.find((c) => c.id === naming.columnId)?.name ??
            ''
          }
          placeholder="e.g. Serial number"
          okLabel={naming.columnId ? 'Save' : 'Add column'}
          onClose={() => setNaming(null)}
          onSave={(name) => {
            setNaming(null)
            const table = campaign.tables.find((t) => t.id === naming.tableId)
            if (!table) return
            if (!naming.columnId) return addColumn(table.id, { kind: 'input', refId: '', name })
            void updateTable(table.id, {
              columns: table.columns.map((c) => (c.id === naming.columnId ? { ...c, name } : c))
            })
          }}
        />
      )}
      {asking && campaign && (
        <RunParamsDialog
          action={asking.action}
          params={actionParams(asking.action, config)}
          deviceName=""
          title={asking.kind === 'fix' ? `Fix with ${asking.action.name}` : `Values for ${asking.action.name}`}
          okLabel={asking.kind === 'fix' ? 'Run fix' : 'Add column'}
          onClose={() => setAsking(null)}
          onRun={(params) => {
            setAsking(null)
            if (asking.kind === 'fix') return runFix(asking.tableId, asking.cell, params)
            addColumn(asking.tableId, { kind: 'action', refId: asking.action.id, params })
          }}
        />
      )}
    </>
  )

  if (!campaign)
    return (
      <div className="settings">
        {head}
        <div className="panel muted">
          No campaigns yet. A campaign is a set of tables: a row for each device and a column for each check, action or
          note, so you can run them device by device and see where each one stands.
        </div>
        {dialogs}
        <Fab label="New campaign" onClick={() => setNaming({ kind: 'campaign', rename: false })} />
      </div>
    )

  return (
    <div className="settings campaigns">
      {head}
      <div className="campaign-main">
        <div className="campaign-head">
          <h3 title={campaign.name}>{campaign.name}</h3>
          {campaigns.length > 1 && (
            <div className="campaign-switch">
              <MenuButton label="Switch…">
                {(close) =>
                  campaigns.map((c) => (
                    <button
                      key={c.id}
                      disabled={c.id === campaign.id}
                      onClick={() => {
                        close()
                        select(c.id)
                      }}
                    >
                      {c.name}
                      <span className="muted small">{campaignSummary(c, config).text}</span>
                    </button>
                  ))
                }
              </MenuButton>
            </div>
          )}
          <div className="spacer" />
          <button onClick={() => setNaming({ kind: 'table' })}>+ Table</button>
          <button onClick={() => setNaming({ kind: 'campaign', rename: true })}>Rename</button>
          <button
            className="danger"
            onClick={() => {
              if (!confirm(`Delete the campaign "${campaign.name}" and its results?`)) return
              void store(campaigns.filter((c) => c.id !== campaign.id))
            }}
          >
            Delete
          </button>
        </div>
        <Hint>
          <p className="muted small">
            Each table has a row for each device and a column for each check, action or text note. Click an empty cell
            to run it on that device, ↻ to run a cell again, or use ▶ on a row, a column, or Run all. Each device runs its
            cells left to right, one at a time; devices run in parallel. A cell that fails skips the rest of that
            device's row in the same run. A failed check with a fix action shows a fix (wrench) button.
          </p>
        </Hint>
        {campaign.tables.length === 0 && (
          <div className="panel muted">This campaign has no tables. Add one with + Table.</div>
        )}
        {campaign.tables.map((table) => (
          <TableView
            key={table.id}
            campaign={campaign}
            table={table}
            config={config}
            statuses={statuses}
            onChange={(patch) => void updateTable(table.id, patch)}
            onAskParams={(action) => setAsking({ kind: 'column', tableId: table.id, action })}
            onTextColumn={(columnId) => setNaming({ kind: 'column', tableId: table.id, columnId })}
            onRename={() => setNaming({ kind: 'table', tableId: table.id })}
            onRemove={() => {
              const used = table.deviceIds.length > 0 || table.columns.length > 0
              if (used && !confirm(`Remove the table "${table.name}" and its results?`)) return
              void update({ tables: campaign.tables.filter((t) => t.id !== table.id) })
            }}
            onFix={(cell, action) => {
              if (actionParams(action, config).length > 0)
                return setAsking({ kind: 'fix', tableId: table.id, cell, action })
              const device = config.devices.find((d) => d.id === cell.deviceId)
              if (!confirm(`Run ${action.name} on ${device?.name ?? 'the device'} to fix it, then check again?`)) return
              runFix(table.id, cell)
            }}
          />
        ))}
      </div>
      {dialogs}
      <Fab label="New campaign" onClick={() => setNaming({ kind: 'campaign', rename: false })} />
    </div>
  )
}

/** A text column's cell: saved when it loses focus or on Enter. */
function ValueCell(props: { value: string; onSave(value: string): void }): React.JSX.Element {
  const [text, setText] = useState(props.value)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(props.value)
  }, [props.value])
  const commit = (): void => {
    if (text !== props.value) props.onSave(text)
  }
  return (
    <input
      className="cell-input"
      value={text}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false
        commit()
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          e.stopPropagation()
          setText(props.value)
        }
      }}
    />
  )
}

function TableView(props: {
  campaign: Campaign
  table: CampaignTable
  config: AppConfig
  statuses: Record<string, DeviceStatus>
  onChange(patch: Partial<CampaignTable>): void
  onAskParams(action: Action): void
  /** Opens the name dialog of a text column; without an id, for a new one. */
  onTextColumn(columnId?: string): void
  onRename(): void
  onRemove(): void
  onFix(cell: CellRef, action: Action): void
}): React.JSX.Element {
  const { campaign, table, config, statuses, onChange, onAskParams } = props
  const actions = programActions(config)
  const customIds = new Set(config.functions.map((f) => f.id))
  const { rows, columns, runnable, target, states } = visible(table, config, actions)
  const cell = (deviceId: string, columnId: string): CampaignCell | undefined =>
    table.cells[cellKey(deviceId, columnId)]
  const online = (d: DeviceConfig): boolean => statuses[d.id]?.state === 'online'

  const all = rows.flatMap((d) => runnable.map((c) => ({ deviceId: d.id, columnId: c.id })))
  const busy = count(states, 'queued', 'running') > 0
  const done = count(states, 'pass')
  const bad = count(states, 'fail', 'error')

  const run = (cells: CellRef[]): void => {
    const todo = cells.filter((r) => !busyState(cell(r.deviceId, r.columnId)))
    if (todo.length === 0) return
    const asking = [...new Set(todo.map((r) => r.columnId))]
      .map((id) => columns.find((c) => c.id === id))
      .map((c) => c && c.kind === 'action' && actions.find((a) => a.id === c.refId))
      .filter((a): a is Action => !!a && !!a.confirm)
    const devices = new Set(todo.map((r) => r.deviceId)).size
    if (
      asking.length > 0 &&
      !confirm(`Run ${asking.map((a) => a.name).join(', ')} on ${devices} device${devices === 1 ? '' : 's'}?`)
    )
      return
    void api
      .runCampaign({ campaignId: campaign.id, tableId: table.id, cells: todo })
      .catch((err) => alert(errorText(err)))
  }

  const addColumn = (kind: 'check' | 'action', refId: string): void => {
    if (kind === 'action') {
      const action = actions.find((a) => a.id === refId)
      if (action && actionParams(action, config).length > 0) return onAskParams(action)
    }
    onChange({ columns: [...table.columns, { id: crypto.randomUUID(), kind, refId }] })
  }
  const removeColumn = (col: CampaignColumn): void => {
    const name = col.kind === 'input' ? col.name : (target(col)?.name ?? 'this column')
    const used = rows.some((d) => cell(d.id, col.id) || table.values[cellKey(d.id, col.id)])
    if (used && !confirm(`Remove ${name} and what it holds from the table?`)) return
    onChange({ columns: table.columns.filter((c) => c.id !== col.id) })
  }
  const addDevices = (ids: string[]): void =>
    onChange({ deviceIds: [...table.deviceIds, ...ids.filter((id) => !table.deviceIds.includes(id))] })
  const removeRow = (d: DeviceConfig): void => {
    const used = columns.some((c) => cell(d.id, c.id) || table.values[cellKey(d.id, c.id)])
    if (used && !confirm(`Remove device ${d.name} and its results from the table?`)) return
    onChange({ deviceIds: table.deviceIds.filter((id) => id !== d.id) })
  }
  const setValue = (deviceId: string, columnId: string, value: string): void => {
    const values = { ...table.values, [cellKey(deviceId, columnId)]: value }
    if (!value) delete values[cellKey(deviceId, columnId)]
    onChange({ values })
  }

  const usedChecks = new Set(table.columns.filter((c) => c.kind === 'check').map((c) => c.refId))
  const usedActions = new Set(table.columns.filter((c) => c.kind === 'action').map((c) => c.refId))
  const missing = config.devices.filter((d) => !table.deviceIds.includes(d.id))
  const groups = [...new Set(missing.map((d) => d.group?.trim()).filter((g): g is string => !!g))].sort()

  return (
    <section className="panel campaign-table-panel">
      <div className="campaign-table-head">
        <h4 title={table.name} onDoubleClick={props.onRename}>
          {table.name}
        </h4>
        <button onClick={props.onRename}>Rename</button>
        <button className="danger" onClick={props.onRemove}>
          Remove table
        </button>
      </div>
      <div className="toolbar campaign-toolbar">
        <button className="primary" disabled={all.length === 0} onClick={() => run(all)}>
          Run all
        </button>
        {busy && <button onClick={() => void api.stopCampaign(campaign.id, table.id)}>Stop</button>}
        <button
          disabled={busy || states.every((s) => !s)}
          onClick={() => void api.clearCampaign(campaign.id, table.id)}
        >
          Clear results
        </button>
        <span className="muted small campaign-summary">
          {all.length === 0
            ? 'Add devices and checks or actions to fill the table.'
            : `${done} of ${all.length} passed${bad ? ` · ${bad} failed` : ''}${busy ? ` · ${count(states, 'running')} running, ${count(states, 'queued')} queued` : ''}`}
        </span>
      </div>

      <div className="campaign-scroll">
        <table className="campaign-table">
          <thead>
            <tr>
              <th className="corner">Device</th>
              {columns.map((col) => {
                if (col.kind === 'input')
                  return (
                    <th key={col.id} className="col-head">
                      <div className="col-head-row">
                        <span
                          className="col-name"
                          title={`${col.name} (double-click to rename)`}
                          onDoubleClick={() => props.onTextColumn(col.id)}
                        >
                          {col.name}
                        </span>
                        <button
                          className="icon-button head-remove"
                          title="Remove this column"
                          onClick={() => removeColumn(col)}
                        >
                          ×
                        </button>
                      </div>
                      <div className="col-sub">
                        <span className="badge text-badge">Text</span>
                      </div>
                    </th>
                  )
                const t = target(col)!
                const kind = col.kind === 'check' ? 'Check' : customIds.has(col.refId) ? 'Custom action' : 'Action'
                const values = col.params && Object.keys(col.params).length ? paramsText(col.params) : ''
                return (
                  <th key={col.id} className="col-head">
                    <div className="col-head-row">
                      <span className="col-name" title={t.name}>
                        {t.name}
                      </span>
                      <button
                        className="icon-button head-run"
                        title={`Run ${t.name} on every device`}
                        onClick={() => run(rows.map((d) => ({ deviceId: d.id, columnId: col.id })))}
                      >
                        <PlayIcon size={12} />
                      </button>
                      <button
                        className="icon-button head-remove"
                        title="Remove this column"
                        onClick={() => removeColumn(col)}
                      >
                        ×
                      </button>
                    </div>
                    <div className="col-sub" title={values}>
                      <span
                        className={`badge ${col.kind === 'check' ? 'group-badge' : customIds.has(col.refId) ? 'function-badge' : 'action-badge'}`}
                      >
                        {kind}
                      </span>
                      {values && <span className="mono">{values}</span>}
                    </div>
                  </th>
                )
              })}
              <th className="add-col">
                <MenuButton label="+ Column">
                  {(close) => (
                    <>
                      <button
                        onClick={() => {
                          close()
                          props.onTextColumn()
                        }}
                      >
                        Text column… <span className="muted small">type notes per device</span>
                      </button>
                      <div className="menu-note muted small">Checks</div>
                      {config.checks.length === 0 && <div className="menu-note muted small">No checks</div>}
                      {config.checks.map((c) => (
                        <button
                          key={c.id}
                          disabled={usedChecks.has(c.id)}
                          onClick={() => {
                            close()
                            addColumn('check', c.id)
                          }}
                        >
                          {c.name}
                          {c.fixActionId && <span className="muted small">has a fix</span>}
                        </button>
                      ))}
                      <div className="menu-note muted small">Actions</div>
                      {actions.length === 0 && <div className="menu-note muted small">No actions</div>}
                      {actions.map((a) => {
                        const asks = actionParams(a, config).length > 0
                        return (
                          <button
                            key={a.id}
                            disabled={usedActions.has(a.id) && !asks}
                            onClick={() => {
                              close()
                              addColumn('action', a.id)
                            }}
                          >
                            {a.name}
                            <span className="muted small">
                              {customIds.has(a.id) ? 'custom' : asks ? 'asks for values' : ''}
                            </span>
                          </button>
                        )
                      })}
                    </>
                  )}
                </MenuButton>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <th className="row-head">
                  <div className="row-head-inner">
                    <span className={`dot ${statuses[d.id]?.state ?? 'offline'}`} />
                    <span className="row-name">{d.name}</span>
                    <span className="row-program muted small">{programOf(config, d)?.name ?? ''}</span>
                    <button
                      className="icon-button head-run"
                      title={`Run every column on ${d.name}`}
                      onClick={() => run(runnable.map((c) => ({ deviceId: d.id, columnId: c.id })))}
                    >
                      <PlayIcon size={12} />
                    </button>
                    <button
                      className="icon-button head-remove"
                      title="Remove this device from the table"
                      onClick={() => removeRow(d)}
                    >
                      ×
                    </button>
                  </div>
                </th>
                {columns.map((col) => {
                  if (col.kind === 'input')
                    return (
                      <td key={col.id}>
                        <ValueCell
                          value={table.values[cellKey(d.id, col.id)] ?? ''}
                          onSave={(v) => setValue(d.id, col.id, v)}
                        />
                      </td>
                    )
                  const c = cell(d.id, col.id)
                  const t = target(col)!
                  const fix =
                    col.kind === 'check' && (c?.state === 'fail' || c?.state === 'error')
                      ? actions.find((a) => a.id === (t as Check).fixActionId)
                      : undefined
                  const runIt = (): void => run([{ deviceId: d.id, columnId: col.id }])
                  return (
                    <td key={col.id}>
                      <div className="cell-wrap">
                        {c ? (
                          <div className={`cell ${c.state}`} title={cellTitle(c)}>
                            <span className="cell-icon">{CELL_ICON[c.state]}</span>
                            <span className="cell-text">{cellText(c)}</span>
                          </div>
                        ) : (
                          <button
                            className="cell none"
                            title={online(d) ? `Run ${t.name} on ${d.name}` : `${d.name} is not online`}
                            onClick={runIt}
                          >
                            <span className="cell-icon">
                              <PlayIcon size={10} />
                            </span>
                            <span className="cell-text">Run</span>
                          </button>
                        )}
                        {fix && (
                          <button
                            className="icon-button cell-fix"
                            disabled={!online(d)}
                            title={online(d) ? `Fix: run ${fix.name}, then check again` : `${d.name} is not online`}
                            aria-label="Fix"
                            onClick={() => props.onFix({ deviceId: d.id, columnId: col.id }, fix)}
                          >
                            <FixIcon size={14} />
                          </button>
                        )}
                        {c && !busyState(c) && (
                          <button
                            className="icon-button cell-redo"
                            title={`${col.kind === 'check' ? 'Check' : 'Run'} again: ${t.name} on ${d.name}`}
                            aria-label="Run again"
                            onClick={runIt}
                          >
                            <RedoIcon size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  )
                })}
                <td />
              </tr>
            ))}
            <tr>
              <th className="add-row">
                <MenuButton label="+ Device">
                  {(close) => (
                    <>
                      {missing.length === 0 && (
                        <div className="menu-note muted small">Every device is in the table.</div>
                      )}
                      {missing.length > 1 && (
                        <button
                          onClick={() => {
                            close()
                            addDevices(missing.map((d) => d.id))
                          }}
                        >
                          All devices <span className="muted small">{missing.length}</span>
                        </button>
                      )}
                      {missing.some(online) && missing.length > 1 && (
                        <button
                          onClick={() => {
                            close()
                            addDevices(missing.filter(online).map((d) => d.id))
                          }}
                        >
                          Online devices <span className="muted small">{missing.filter(online).length}</span>
                        </button>
                      )}
                      {[...new Set(missing.map((d) => programOf(config, d)).filter((p) => !!p))].map((p) => (
                        <button
                          key={`p-${p!.id}`}
                          onClick={() => {
                            close()
                            addDevices(missing.filter((d) => programOf(config, d)?.id === p!.id).map((d) => d.id))
                          }}
                        >
                          Devices with {p!.name}{' '}
                          <span className="muted small">
                            {missing.filter((d) => programOf(config, d)?.id === p!.id).length}
                          </span>
                        </button>
                      ))}
                      {groups.map((g) => (
                        <button
                          key={`g-${g}`}
                          onClick={() => {
                            close()
                            addDevices(missing.filter((d) => d.group?.trim() === g).map((d) => d.id))
                          }}
                        >
                          Group {g}{' '}
                          <span className="muted small">{missing.filter((d) => d.group?.trim() === g).length}</span>
                        </button>
                      ))}
                      {missing.length > 1 && <div className="menu-sep" />}
                      {missing.map((d) => (
                        <button
                          key={d.id}
                          onClick={() => {
                            close()
                            addDevices([d.id])
                          }}
                        >
                          <span>
                            <span className={`dot ${statuses[d.id]?.state ?? 'offline'}`} /> {d.name}
                          </span>
                          <span className="muted small">{programOf(config, d)?.name ?? ''}</span>
                        </button>
                      ))}
                    </>
                  )}
                </MenuButton>
              </th>
              <td colSpan={columns.length + 1} />
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}
