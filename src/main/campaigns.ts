import fs from 'node:fs'
import path from 'node:path'
import { coreLabel, indexChecks, leaves, newId, uniqueLeaves } from '../shared/checkTree'
import { programActions } from '../shared/functionTree'
import {
  cellKey,
  type ActionRun,
  type AppConfig,
  type Campaign,
  type CampaignCell,
  type CampaignCells,
  type CampaignTable,
  type CheckResult,
  type DeviceConfig,
  type DeviceStatus
} from '../shared/types'
import type { ActionRunner } from './actions'
import { runCore, type CoreRunner } from './checks'
import type { History } from './history'
import { configDir } from './paths'

const SAVE_DELAY_MS = 500

type CellRef = { deviceId: string; columnId: string }
type Outcome = Omit<CampaignCell, 'at' | 'tookMs'>

/** One "Run" request: a failed cell skips the device's later cells of the same request, Stop drops what's left. */
interface Batch {
  campaignId: string
  tableId: string
  stopped: boolean
  failed: Set<string>
}

interface Job extends CellRef {
  batch: Batch
  /** The result shown before it was queued, restored if it never runs. */
  previous?: CampaignCell
  /** Run this action first, then the check. */
  fix?: { actionId: string; params: Record<string, string> }
}

function campaignsPath(): string {
  return path.join(configDir(), 'campaigns.json')
}

const busy = (cell?: CampaignCell): boolean => cell?.state === 'queued' || cell?.state === 'running'

function loadTable(t: Partial<CampaignTable>, name: string): CampaignTable {
  return {
    id: String(t.id ?? newId()),
    name: String(t.name ?? name),
    deviceIds: Array.isArray(t.deviceIds) ? t.deviceIds : [],
    columns: Array.isArray(t.columns) ? t.columns : [],
    cells: Object.fromEntries(
      Object.entries(t.cells ?? {}).map(([k, cell]) => [
        k,
        busy(cell) ? { ...cell, state: 'stopped', message: 'Interrupted' } : cell
      ])
    ),
    values: t.values && typeof t.values === 'object' ? t.values : {}
  }
}

/** Runs campaign cells: each device one cell at a time, devices in parallel. Results are saved to campaigns.json. */
export class CampaignRunner {
  private list: Campaign[] = []
  private config: Pick<AppConfig, 'checks' | 'actions' | 'functions' | 'programs' | 'devices'> = {
    checks: [],
    actions: [],
    functions: [],
    programs: [],
    devices: []
  }
  private queues = new Map<string, Job[]>()
  private pumping = new Set<string>()
  /** Device id → the action run its current cell started. */
  private actionRuns = new Map<string, { campaignId: string; tableId: string; runId: string }>()
  private batches = new Set<Batch>()
  private timer: NodeJS.Timeout | undefined

  constructor(
    private deps: { runner: CoreRunner; actions: ActionRunner; history: History; statuses(): DeviceStatus[] },
    private emit: (campaign: Campaign) => void
  ) {}

  /**
   * A damaged file is moved aside. Cells left queued or running by a crash read as stopped. Campaigns saved before
   * they had tables become one table.
   */
  load(): void {
    const file = campaignsPath()
    if (!fs.existsSync(file)) return
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as { campaigns?: (Campaign & Partial<CampaignTable>)[] }
      this.list = (raw.campaigns ?? []).map((c) => ({
        id: String(c.id),
        name: String(c.name ?? ''),
        tables: Array.isArray(c.tables)
          ? c.tables.map((t, i) => loadTable(t, `Table ${i + 1}`))
          : [loadTable({ deviceIds: c.deviceIds, columns: c.columns, cells: c.cells }, 'Table 1')]
      }))
    } catch (err) {
      console.error('Unreadable campaigns, starting without them:', (err as Error).message)
      fs.renameSync(file, `${file}.bad-${Date.now()}`)
    }
  }

  /** Nothing is pruned here: a missing check or device only hides its column or row. */
  configure(config: AppConfig): void {
    this.config = config
  }

  all(): Campaign[] {
    return this.list
  }

  /** Names, tables, rows, columns and typed values come from `next`; results stay as they are here. */
  save(next: Campaign[]): Campaign[] {
    for (const old of this.list) {
      const c = next.find((n) => n.id === old.id)
      for (const t of old.tables) if (!c?.tables.some((x) => x.id === t.id)) this.stop(old.id, t.id)
    }
    this.list = next.map((c) => {
      const old = this.list.find((o) => o.id === c.id)
      return {
        id: c.id,
        name: c.name.trim(),
        tables: c.tables.map((t) => {
          const oldTable = old?.tables.find((o) => o.id === t.id)
          const devices = new Set(t.deviceIds)
          const columns = new Set(t.columns.map((col) => col.id))
          const kept = ([k]: [string, unknown]): boolean => {
            const [deviceId, columnId] = k.split('/')
            return devices.has(deviceId) && columns.has(columnId)
          }
          return {
            id: t.id,
            name: t.name.trim(),
            deviceIds: [...t.deviceIds],
            columns: t.columns.map((col) => ({ ...col })),
            cells: Object.fromEntries(Object.entries(oldTable?.cells ?? {}).filter(kept)),
            values: Object.fromEntries(
              Object.entries(t.values ?? {}).filter((e) => kept(e) && typeof e[1] === 'string' && e[1] !== '')
            )
          }
        })
      }
    })
    this.write()
    return this.list
  }

  run(target: CampaignCells): void {
    const { campaign, table } = this.get(target.campaignId, target.tableId)
    const batch: Batch = { campaignId: campaign.id, tableId: table.id, stopped: false, failed: new Set() }
    const touched = new Set<string>()
    for (const { deviceId, columnId } of target.cells) {
      const column = table.columns.find((c) => c.id === columnId)
      if (!table.deviceIds.includes(deviceId) || !column || column.kind === 'input') continue
      if (this.enqueue(table, { deviceId, columnId, batch })) touched.add(deviceId)
    }
    if (touched.size > 0) this.batches.add(batch)
    this.changed(campaign)
    for (const deviceId of touched) void this.pump(deviceId)
  }

  /** Runs the fix action of a check cell's check, then the check again. */
  fix(target: CampaignCells, params: Record<string, string>): void {
    const { campaign, table } = this.get(target.campaignId, target.tableId)
    const [ref] = target.cells
    const column = table.columns.find((c) => c.id === ref?.columnId)
    const check = column?.kind === 'check' ? this.config.checks.find((c) => c.id === column.refId) : undefined
    if (!ref || !check?.fixActionId) throw new Error('This check has no fix action.')
    const batch: Batch = { campaignId: campaign.id, tableId: table.id, stopped: false, failed: new Set() }
    if (!this.enqueue(table, { ...ref, batch, fix: { actionId: check.fixActionId, params } })) return
    this.batches.add(batch)
    this.changed(campaign)
    void this.pump(ref.deviceId)
  }

  stop(campaignId: string, tableId: string): void {
    const mine = (b: Batch): boolean => b.campaignId === campaignId && b.tableId === tableId
    for (const b of this.batches) if (mine(b)) b.stopped = true
    for (const [deviceId, queue] of this.queues) {
      for (const j of queue) if (mine(j.batch)) this.restore(j)
      this.queues.set(
        deviceId,
        queue.filter((j) => !mine(j.batch))
      )
    }
    for (const run of this.actionRuns.values())
      if (run.campaignId === campaignId && run.tableId === tableId) this.deps.actions.stop(run.runId)
    const campaign = this.list.find((c) => c.id === campaignId)
    if (campaign) this.changed(campaign)
  }

  /** On lock: drops every queue; running actions end as their connections close. */
  stopAll(): void {
    for (const c of this.list) for (const t of c.tables) this.stop(c.id, t.id)
  }

  clear(campaignId: string, tableId: string, cells?: CellRef[]): void {
    const { campaign, table } = this.get(campaignId, tableId)
    const keys = cells ? cells.map((c) => cellKey(c.deviceId, c.columnId)) : Object.keys(table.cells)
    for (const key of keys) if (!busy(table.cells[key])) delete table.cells[key]
    this.changed(campaign)
  }

  flush(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.write()
  }

  private get(campaignId: string, tableId: string): { campaign: Campaign; table: CampaignTable } {
    const campaign = this.list.find((c) => c.id === campaignId)
    const table = campaign?.tables.find((t) => t.id === tableId)
    if (!campaign || !table) throw new Error('This campaign table no longer exists.')
    return { campaign, table }
  }

  private table(batch: Batch): { campaign: Campaign; table: CampaignTable } | undefined {
    const campaign = this.list.find((c) => c.id === batch.campaignId)
    const table = campaign?.tables.find((t) => t.id === batch.tableId)
    return campaign && table ? { campaign, table } : undefined
  }

  /** Marks the cell queued; false if it is already queued or running. */
  private enqueue(table: CampaignTable, job: Job): boolean {
    const key = cellKey(job.deviceId, job.columnId)
    const previous = table.cells[key]
    if (busy(previous)) return false
    table.cells[key] = { state: 'queued', at: Date.now() }
    const queue = this.queues.get(job.deviceId) ?? []
    queue.push({ ...job, previous })
    this.queues.set(job.deviceId, queue)
    return true
  }

  private restore(job: Job): void {
    const found = this.table(job.batch)
    if (!found) return
    const key = cellKey(job.deviceId, job.columnId)
    if (job.previous) found.table.cells[key] = job.previous
    else delete found.table.cells[key]
  }

  private async pump(deviceId: string): Promise<void> {
    if (this.pumping.has(deviceId)) return
    this.pumping.add(deviceId)
    try {
      for (;;) {
        const job = this.queues.get(deviceId)?.shift()
        if (!job) break
        const found = this.table(job.batch)
        if (!found) continue
        const { campaign, table } = found
        const key = cellKey(job.deviceId, job.columnId)
        if (job.batch.stopped) {
          this.restore(job)
          this.changed(campaign)
          continue
        }
        if (job.batch.failed.has(deviceId)) {
          table.cells[key] = {
            state: 'skipped',
            at: Date.now(),
            message: 'Skipped: an earlier column failed on this device'
          }
          this.changed(campaign)
          continue
        }
        const startedAt = Date.now()
        table.cells[key] = { state: 'running', at: startedAt, message: job.fix ? 'Fixing…' : undefined }
        this.changed(campaign)
        let result: Outcome
        try {
          result = await this.runCell(campaign, table, job)
        } catch (err) {
          result = { state: 'error', message: (err as Error).message }
        }
        table.cells[key] = { ...result, at: Date.now(), tookMs: Date.now() - startedAt }
        if (result.state !== 'pass') job.batch.failed.add(deviceId)
        this.changed(campaign)
      }
    } finally {
      this.pumping.delete(deviceId)
      for (const b of this.batches)
        if (![...this.queues.values()].some((q) => q.some((j) => j.batch === b))) this.batches.delete(b)
    }
  }

  private async runCell(campaign: Campaign, table: CampaignTable, job: Job): Promise<Outcome> {
    const device = this.config.devices.find((d) => d.id === job.deviceId)
    const column = table.columns.find((c) => c.id === job.columnId)
    if (!device || !column) return { state: 'error', message: 'This device or column no longer exists' }
    if (this.deps.statuses().find((s) => s.id === device.id)?.state !== 'online')
      return { state: 'error', message: 'Device not connected' }

    if (column.kind === 'action') {
      const run = await this.runAction(campaign, table, device, column.refId, column.params ?? {})
      return run.state === 'pass' ? { state: 'pass' } : failure(run)
    }
    if (!job.fix) return this.runCheck(campaign, device, column.refId)

    const fixName = programActions(this.config).find((a) => a.id === job.fix!.actionId)?.name ?? 'the fix'
    const run = await this.runAction(campaign, table, device, job.fix.actionId, job.fix.params)
    if (run.state !== 'pass') {
      const f = failure(run)
      return { ...f, message: `${fixName}: ${f.message}` }
    }
    const after = await this.runCheck(campaign, device, column.refId)
    return {
      ...after,
      message:
        after.state === 'pass'
          ? `Fixed by ${fixName}${after.message ? ` · ${after.message}` : ''}`
          : `Still failing after ${fixName}: ${after.message}`
    }
  }

  private async runCheck(campaign: Campaign, device: DeviceConfig, checkId: string): Promise<Outcome> {
    const index = indexChecks(this.config.checks)
    const check = index.get(checkId)
    if (!check) return { state: 'error', message: 'This check no longer exists' }
    const cores = uniqueLeaves(leaves(check, index)).map((l) => l.core)
    if (cores.length === 0) return { state: 'pass', message: 'Nothing to check' }
    const startedAt = Date.now()
    const results: CheckResult[] = []
    for (const core of cores) results.push(await runCore(this.deps.runner, device.id, core))
    this.deps.history.recordChecks(device, results, startedAt, `campaign ${campaign.name}`)
    const fail = results.find((r) => r.state === 'fail')
    const bad = fail ?? results.find((r) => r.state !== 'pass')
    if (bad) {
      const core = cores.find((c) => c.id === bad.checkId)!
      const message = bad.message ?? bad.state
      return {
        state: fail ? 'fail' : 'error',
        message: check.kind === 'group' ? `${coreLabel(core)}: ${message}` : message
      }
    }
    return {
      state: 'pass',
      message: cores.length === 1 ? results[0].actual : `${cores.length}/${cores.length} passed`
    }
  }

  private async runAction(
    campaign: Campaign,
    table: CampaignTable,
    device: DeviceConfig,
    actionId: string,
    params: Record<string, string>
  ): Promise<ActionRun> {
    if (!programActions(this.config).some((a) => a.id === actionId)) throw new Error('This action no longer exists')
    const runId = this.deps.actions.run(device.id, actionId, params)
    this.actionRuns.set(device.id, { campaignId: campaign.id, tableId: table.id, runId })
    try {
      return await this.deps.actions.finished(runId)
    } finally {
      this.actionRuns.delete(device.id)
    }
  }

  private changed(campaign: Campaign): void {
    this.emit(campaign)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      this.write()
    }, SAVE_DELAY_MS)
  }

  private write(): void {
    try {
      const file = campaignsPath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 2, campaigns: this.list }, null, 1), 'utf-8')
      fs.renameSync(`${file}.tmp`, file)
    } catch (err) {
      console.error('Could not save campaigns:', (err as Error).message)
    }
  }
}

function failure(run: ActionRun): Outcome {
  if (run.state === 'stopped') return { state: 'stopped', message: 'Stopped' }
  const at = run.steps.findIndex((s) => s.state === 'fail')
  const step = run.steps[at]
  return { state: 'fail', message: step ? `Step ${at + 1}, ${step.label}: ${step.message ?? 'failed'}` : 'Failed' }
}
