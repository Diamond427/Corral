import type {
  Action,
  AppConfig,
  Check,
  CheckGroup,
  CheckPart,
  CheckResult,
  CheckState,
  CoreCheck,
  CoreType,
  CountOperator,
  DeviceConfig,
  Program,
  SizeUnit
} from './types'
// Circular with these modules; only used inside functions, after every module has loaded.
import { normalizeParams } from './actionTree'
import { RESERVED_FUNCTION_PARAMS } from './functionTree'

export type CheckSource = Pick<AppConfig, 'checks' | 'programs'>
export type CheckIndex = Map<string, Check>

export const newId = (): string => crypto.randomUUID()

export const indexChecks = (checks: Check[]): CheckIndex => new Map(checks.map((c) => [c.id, c]))

export const CORE_LABEL: Record<CoreType, string> = {
  checksum: 'Checksum',
  fileCount: 'File count',
  fileSize: 'File size',
  function: 'Custom action',
  script: 'Custom check'
}

export function coreLabel(core: CoreCheck): string {
  if (core.name.trim()) return core.name
  if (core.type === 'function') return 'Custom action check'
  if (core.type === 'script') return 'Custom check'
  return `${CORE_LABEL[core.type]} ${core.path || '(no path)'}`
}

export const SIZE_UNITS: Record<SizeUnit, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }
export const OPERATOR_SIGN: Record<CountOperator, string> = { eq: '=', gte: '≥', lte: '≤' }

export function expectedBytes(core: CoreCheck): number | undefined {
  if (core.expectedSize === undefined) return undefined
  return Math.round(core.expectedSize * SIZE_UNITS[core.sizeUnit ?? 'B'])
}

export function formatBytes(bytes: number): string {
  const units = Object.entries(SIZE_UNITS).reverse()
  const [unit, size] = units.find(([, size]) => bytes >= size) ?? ['B', 1]
  return unit === 'B' ? `${bytes} B` : `${Number((bytes / size).toFixed(2))} ${unit}`
}

export interface Leaf {
  core: CoreCheck
  /** Names of the included checks between the top-level check and this core check. */
  path: string[]
}

/** Every core check in `check`, following included checks. A group that includes itself is not followed again. */
export function leaves(check: Check, index: CheckIndex, path: string[] = [], seen = new Set<string>()): Leaf[] {
  if (check.kind === 'core') return [{ core: check, path }]
  if (seen.has(check.id)) return []
  const inner = new Set(seen).add(check.id)
  const out: Leaf[] = []
  for (const part of check.items) {
    if (part.kind === 'core') {
      out.push({ core: part, path })
      continue
    }
    const child = index.get(part.checkId)
    if (child) out.push(...leaves(child, index, child.kind === 'group' ? [...path, child.name] : path, inner))
  }
  return out
}

/** A check included in several places is measured once. */
export function uniqueLeaves(list: Leaf[]): Leaf[] {
  const seen = new Set<string>()
  return list.filter((l) => !seen.has(l.core.id) && !!seen.add(l.core.id))
}

export function programOf(source: CheckSource, device: DeviceConfig): Program | undefined {
  return device.programId ? source.programs.find((p) => p.id === device.programId) : undefined
}

/** The device's program checks, then any marked common (each once). */
export function deviceChecks(source: CheckSource, device: DeviceConfig): Check[] {
  const index = indexChecks(source.checks)
  const program = programOf(source, device)
  const seen = new Set<string>()
  const out: Check[] = []
  const add = (c: Check | undefined): void => {
    if (!c || seen.has(c.id)) return
    seen.add(c.id)
    out.push(c)
  }
  for (const id of program?.checkIds ?? []) add(index.get(id))
  for (const c of source.checks) if (c.common) add(c)
  return out
}

export function deviceCores(source: CheckSource, device: DeviceConfig): CoreCheck[] {
  const index = indexChecks(source.checks)
  return uniqueLeaves(deviceChecks(source, device).flatMap((c) => leaves(c, index))).map((l) => l.core)
}

export type Verdict = CheckState | 'none'

/** Worst state: running > fail/error > none (not run yet) > pass. */
export function verdictOf(cores: CoreCheck[], results: Map<string, CheckResult>): Verdict {
  const states = cores.map((c) => results.get(c.id)?.state)
  if (states.length === 0) return 'none'
  if (states.includes('running')) return 'running'
  if (states.some((s) => s === 'fail' || s === 'error')) return 'fail'
  if (states.every((s) => s === 'pass')) return 'pass'
  return 'none'
}

/** Whether `fromId` is `toId` or includes it at any depth. Including `fromId` in `toId` would then loop. */
export function reaches(fromId: string, toId: string, index: CheckIndex, seen = new Set<string>()): boolean {
  if (fromId === toId) return true
  if (seen.has(fromId)) return false
  seen.add(fromId)
  const check = index.get(fromId)
  return check?.kind === 'group' && check.items.some((p) => p.kind === 'ref' && reaches(p.checkId, toId, index, seen))
}

/** Everything stored in the checks file. */
export type Catalog = Pick<AppConfig, 'checks' | 'actions' | 'programs' | 'functions'>

export function usersOf(id: string, catalog: Catalog): { checks: CheckGroup[]; actions: Action[]; programs: Program[] } {
  return {
    checks: catalog.checks.filter(
      (c): c is CheckGroup => c.kind === 'group' && c.items.some((p) => p.kind === 'ref' && p.checkId === id)
    ),
    actions: catalog.actions.filter((a) => a.steps.some((s) => s.kind === 'check' && s.checkId === id)),
    programs: catalog.programs.filter((p) => p.checkIds.includes(id))
  }
}

/** Removes a check and every reference to it. */
export function withoutCheck(catalog: Catalog, id: string): Catalog {
  return {
    ...catalog,
    checks: catalog.checks
      .filter((c) => c.id !== id)
      .map((c) => (c.kind === 'group' ? { ...c, items: c.items.filter((p) => p.kind !== 'ref' || p.checkId !== id) } : c)),
    actions: catalog.actions.map((a) => ({ ...a, steps: a.steps.filter((s) => s.kind !== 'check' || s.checkId !== id) })),
    programs: catalog.programs.map((p) => ({ ...p, checkIds: p.checkIds.filter((x) => x !== id) }))
  }
}

export function cloneCheck(check: Check, name: string): Check {
  if (check.kind === 'core') return { ...check, id: newId(), name }
  return { ...check, id: newId(), name, items: check.items.map((p) => ({ ...p, id: newId() })) }
}

export function uniqueName(name: string, taken: Iterable<string>): string {
  const names = new Set(taken)
  if (!names.has(name)) return name
  for (let i = 2; ; i++) if (!names.has(`${name} (${i})`)) return `${name} (${i})`
}

/** Tags the checks file next to the executable. */
export const CHECKS_FORMAT = 'corral/catalog'

// ---------- validation and migration ----------

export type Raw = Record<string, unknown>
export const str = (r: Raw, k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : '')

const num = (r: Raw, k: string): number | undefined =>
  typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : undefined

/** Function arguments: string values only; empty ones are dropped (they mean the default). */
export function normalizeArgs(raw: unknown): Record<string, string> {
  if (!isObject(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''))
}

function normalizeCore(r: Raw, where: string): CoreCheck {
  const type = r.type as CoreType
  if (typeof type !== 'string' || !Object.hasOwn(CORE_LABEL, type)) throw new Error(`${where}: unknown check type "${String(r.type)}"`)
  const base = { kind: 'core' as const, id: str(r, 'id') || newId(), name: str(r, 'name'), type, path: str(r, 'path') }
  if (type === 'function') {
    if (!str(r, 'functionId')) throw new Error(`${where}: function check has no function`)
    return { ...base, path: '', functionId: str(r, 'functionId'), args: normalizeArgs(r.args) }
  }
  if (type === 'script') {
    const params = normalizeParams(r.params, `${where} › ${base.name || 'custom check'}`, RESERVED_FUNCTION_PARAMS)
    return { ...base, path: '', code: str(r, 'code'), params }
  }
  const sudo = r.sudo === true || undefined
  if (type === 'checksum') {
    const algorithm = r.algorithm === 'md5' || r.algorithm === 'sha256' ? r.algorithm : 'cksum'
    let expectedHash = str(r, 'expectedHash')
    // cksum values used to be "CRC BYTES"; the CRC is the same, so keep just that.
    if (algorithm === 'cksum' && /^\d+\s+\d+$/.test(expectedHash.trim())) expectedHash = expectedHash.trim().split(/\s+/)[0]
    return { ...base, sudo, algorithm, expectedHash }
  }
  const operator: CountOperator = r.operator === 'gte' || r.operator === 'lte' ? r.operator : 'eq'
  const files = { pattern: str(r, 'pattern'), recursive: r.recursive === true, operator }
  if (type === 'fileCount') return { ...base, sudo, ...files, expectedCount: num(r, 'expectedCount') }
  const sizeUnit = typeof r.sizeUnit === 'string' && Object.hasOwn(SIZE_UNITS, r.sizeUnit) ? (r.sizeUnit as SizeUnit) : 'B'
  return { ...base, sudo, ...files, expectedSize: num(r, 'expectedSize'), sizeUnit }
}

export const isObject = (x: unknown): x is Raw => !!x && typeof x === 'object'

/** Groups saved before checks had a kind have none. */
function isCurrentGroup(r: Raw): boolean {
  return (
    (r.kind === 'group' || r.kind === undefined) &&
    Array.isArray(r.items) &&
    r.items.every((p) => isObject(p) && (p.kind === 'core' || p.kind === 'ref'))
  )
}

function normalizeGroup(r: Raw, where: string): CheckGroup {
  const name = str(r, 'name')
  const items = (r.items as Raw[]).map((p, i): CheckPart => {
    const at = `${where} › ${name || 'check'} #${i + 1}`
    if (p.kind === 'core') return normalizeCore(p, at)
    if (!str(p, 'checkId')) throw new Error(`${at}: included check has no id`)
    return { kind: 'ref', id: str(p, 'id') || newId(), checkId: str(p, 'checkId') }
  })
  return { kind: 'group', id: str(r, 'id') || newId(), name, items }
}

/** Older versions had single checks and nested groups; sub-groups become their own checks, included by reference. */
function migrateLegacy(r: Raw, where: string): Check[] {
  const name = str(r, 'name')
  const id = str(r, 'id') || newId()
  const isGroup = r.kind === 'group' || (r.kind === undefined && Array.isArray(r.items))
  if (!isGroup) return [normalizeCore(r, where)]
  const out: Check[] = []
  const items: CheckPart[] = []
  for (const [i, child] of (Array.isArray(r.items) ? r.items : []).entries()) {
    if (!isObject(child)) continue
    const at = `${where} › ${name || 'group'} #${i + 1}`
    const childIsGroup = child.kind === 'group' || (child.kind === undefined && Array.isArray(child.items))
    if (!childIsGroup) {
      items.push(normalizeCore(child, at))
      continue
    }
    const sub = migrateLegacy(child, at)
    out.push(...sub)
    items.push({ kind: 'ref', id: newId(), checkId: sub[0].id })
  }
  return [{ kind: 'group', id, name, items }, ...out]
}

/** Validates checks from config.json or an import file, migrating the older format. */
export function normalizeChecks(raw: unknown[], onError: (message: string) => void): Check[] {
  const out: Check[] = []
  raw.forEach((r, i) => {
    const where = `check ${i + 1}`
    try {
      if (!isObject(r)) throw new Error(`${where}: not an object`)
      const first = out.length
      if (r.kind === 'core') out.push(normalizeCore(r, where))
      else if (isCurrentGroup(r)) out.push(normalizeGroup(r, where))
      else out.push(...migrateLegacy(r, where))
      if (str(r, 'fixActionId') && out[first]) out[first].fixActionId = str(r, 'fixActionId')
      if (r.common === true && out[first]) out[first].common = true
    } catch (err) {
      onError((err as Error).message)
    }
  })
  const names = new Set<string>()
  for (const c of out) {
    c.name = uniqueName(c.name || 'Unnamed check', names)
    names.add(c.name)
  }
  return out
}

/** Ids from `raw[key]` that are in `known`. */
export function knownIds(raw: Raw, key: string, known: Set<string>): string[] {
  const list = Array.isArray(raw[key]) ? (raw[key] as unknown[]) : []
  return list.filter((id): id is string => typeof id === 'string' && known.has(id))
}

export function normalizePrograms(raw: unknown, checks: Check[], actions: Action[]): Program[] {
  if (!Array.isArray(raw)) return []
  const checkIds = new Set(checks.map((c) => c.id))
  const actionIds = new Set(actions.map((a) => a.id))
  return raw.filter(isObject).map((r) => ({
    id: str(r, 'id') || newId(),
    name: str(r, 'name'),
    checkIds: knownIds(r, 'checkIds', checkIds),
    actionIds: knownIds(r, 'actionIds', actionIds)
  }))
}
