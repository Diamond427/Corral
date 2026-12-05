import fs from 'node:fs'
import path from 'node:path'
import { coreLabel, indexChecks, leaves, uniqueLeaves } from '../shared/checkTree'
import {
  HISTORY_LIMIT,
  type AppConfig,
  type CheckResult,
  type DeviceConfig,
  type UsageEntry,
  type UsageHistory,
  type UsageKind
} from '../shared/types'
import { configDir } from './paths'

const SAVE_DELAY_MS = 1000

interface ItemHistory {
  recent: UsageEntry[]
  lastByDevice: Record<string, UsageEntry>
}

interface Stored {
  version: 1
  check: Record<string, ItemHistory>
  action: Record<string, ItemHistory>
}

const empty = (): Stored => ({ version: 1, check: {}, action: {} })

function historyPath(): string {
  return path.join(configDir(), 'history.json')
}

/** Last runs of every check and action, saved to history.json in the config folder. */
export class History {
  private data: Stored = empty()
  private config: Pick<AppConfig, 'checks' | 'actions' | 'devices'> = { checks: [], actions: [], devices: [] }
  private timer: NodeJS.Timeout | undefined

  constructor(private emit: (kind: UsageKind, id: string) => void) {}

  /** A damaged file is moved aside instead of stopping the app: history is nice to have, not essential. */
  load(): void {
    const file = historyPath()
    if (!fs.existsSync(file)) return
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<Stored>
      this.data = { version: 1, check: raw.check ?? {}, action: raw.action ?? {} }
    } catch (err) {
      console.error('Unreadable history, starting a new one:', (err as Error).message)
      fs.renameSync(file, `${file}.bad-${Date.now()}`)
    }
  }

  /** Forgets removed checks and actions, and the per-device rows of removed devices. */
  configure(config: AppConfig): void {
    this.config = config
    const devices = new Set(config.devices.map((d) => d.id))
    const live: Record<UsageKind, Set<string>> = {
      check: new Set(config.checks.map((c) => c.id)),
      action: new Set([...config.actions, ...config.functions].map((a) => a.id))
    }
    let changed = false
    for (const kind of ['check', 'action'] as const) {
      for (const [id, item] of Object.entries(this.data[kind])) {
        if (!live[kind].has(id)) {
          delete this.data[kind][id]
          changed = true
          continue
        }
        for (const deviceId of Object.keys(item.lastByDevice))
          if (!devices.has(deviceId)) {
            delete item.lastByDevice[deviceId]
            changed = true
          }
      }
    }
    if (changed) this.scheduleSave()
  }

  get(kind: UsageKind, id: string): UsageHistory {
    const item = this.data[kind][id]
    return {
      recent: item?.recent ?? [],
      lastByDevice: Object.values(item?.lastByDevice ?? {}).sort((a, b) => b.at - a.at)
    }
  }

  record(kind: UsageKind, id: string, entry: Omit<UsageEntry, 'device'>): void {
    const device = this.config.devices.find((d) => d.id === entry.deviceId)
    const full: UsageEntry = { ...entry, device: device?.name ?? entry.deviceId }
    const item = (this.data[kind][id] ??= { recent: [], lastByDevice: {} })
    item.recent = [full, ...item.recent].slice(0, HISTORY_LIMIT)
    item.lastByDevice[entry.deviceId] = full
    this.scheduleSave()
    this.emit(kind, id)
  }

  /**
   * Records every check whose core checks were all measured in `results`, so a check included in a group gets its
   * own entry too.
   */
  recordChecks(device: DeviceConfig, results: CheckResult[], startedAt: number, via?: string): void {
    const byId = new Map(results.map((r) => [r.checkId, r]))
    const index = indexChecks(this.config.checks)
    const at = Date.now()
    for (const check of this.config.checks) {
      const cores = uniqueLeaves(leaves(check, index)).map((l) => l.core)
      const measured = cores.map((c) => byId.get(c.id))
      if (cores.length === 0 || measured.some((r) => !r || r.state === 'running')) continue
      const fail = measured.find((r) => r!.state === 'fail')
      const bad = fail ?? measured.find((r) => r!.state === 'error')
      const core = bad && cores.find((c) => c.id === bad.checkId)
      const message = bad && (check.kind === 'group' ? `${coreLabel(core!)}: ${bad.message ?? bad.state}` : bad.message)
      const state = fail ? 'fail' : bad ? 'error' : 'pass'
      this.record('check', check.id, { at, deviceId: device.id, state, message, via, tookMs: at - startedAt })
    }
  }

  flush(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.write()
  }

  private scheduleSave(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      this.write()
    }, SAVE_DELAY_MS)
  }

  private write(): void {
    try {
      const file = historyPath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.data), 'utf-8')
      fs.renameSync(`${file}.tmp`, file)
    } catch (err) {
      console.error('Could not save history:', (err as Error).message)
    }
  }
}
