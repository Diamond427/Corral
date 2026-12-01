import type { AppConfig, Check, CheckGroup, CheckPart, CheckResult, CheckState, CoreCheck, CoreType, DeviceConfig, Program } from './types'

export type CheckSource = Pick<AppConfig, 'checks' | 'programs'>
export type CheckIndex = Map<string, Check>

const newId = (): string => crypto.randomUUID()

export const indexChecks = (checks: Check[]): CheckIndex => new Map(checks.map((c) => [c.id, c]))

export function coreLabel(core: CoreCheck): string {
  if (core.name.trim()) return core.name
  return `${core.type === 'checksum' ? 'Checksum' : 'File count'} ${core.path || '(no path)'}`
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

export function deviceChecks(source: CheckSource, device: DeviceConfig): Check[] {
  const program = programOf(source, device)
  if (!program) return []
  const index = indexChecks(source.checks)
  return program.checkIds.map((id) => index.get(id)).filter((c): c is Check => !!c)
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

export function usersOf(id: string, checks: Check[], programs: Program[]): { checks: CheckGroup[]; programs: Program[] } {
  return {
    checks: checks.filter(
      (c): c is CheckGroup => c.kind === 'group' && c.items.some((p) => p.kind === 'ref' && p.checkId === id)
    ),
    programs: programs.filter((p) => p.checkIds.includes(id))
  }
}

/** Removes a check and every reference to it. */
export function withoutCheck(source: CheckSource, id: string): CheckSource {
  return {
    checks: source.checks
      .filter((c) => c.id !== id)
      .map((c) => (c.kind === 'group' ? { ...c, items: c.items.filter((p) => p.kind !== 'ref' || p.checkId !== id) } : c)),
    programs: source.programs.map((p) => ({ ...p, checkIds: p.checkIds.filter((x) => x !== id) }))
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
export const CHECKS_FORMAT = 'jetson-manager/checks'

// ---------- validation and migration ----------

type Raw = Record<string, unknown>
const str = (r: Raw, k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : '')

function normalizeCore(r: Raw, where: string): CoreCheck {
  const type: CoreType | null = r.type === 'fileCount' ? 'fileCount' : r.type === 'checksum' ? 'checksum' : null
  if (!type) throw new Error(`${where}: unknown check type "${String(r.type)}"`)
  const base = { kind: 'core' as const, id: str(r, 'id') || newId(), name: str(r, 'name'), type, path: str(r, 'path') }
  const sudo = r.sudo === true || undefined
  if (type === 'checksum') {
    const algorithm = r.algorithm === 'md5' || r.algorithm === 'sha256' ? r.algorithm : 'cksum'
    return { ...base, sudo, algorithm, expectedHash: str(r, 'expectedHash') }
  }
  return {
    ...base,
    sudo,
    pattern: str(r, 'pattern'),
    recursive: r.recursive === true,
    operator: r.operator === 'gte' || r.operator === 'lte' ? r.operator : 'eq',
    expectedCount: typeof r.expectedCount === 'number' ? r.expectedCount : undefined
  }
}

const isObject = (x: unknown): x is Raw => !!x && typeof x === 'object'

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
      if (r.kind === 'core') out.push(normalizeCore(r, where))
      else if (isCurrentGroup(r)) out.push(normalizeGroup(r, where))
      else out.push(...migrateLegacy(r, where))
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

export function normalizePrograms(raw: unknown, checks: Check[]): Program[] {
  if (!Array.isArray(raw)) return []
  const ids = new Set(checks.map((c) => c.id))
  return raw.filter(isObject).map((r) => ({
    id: str(r, 'id') || newId(),
    name: str(r, 'name'),
    checkIds: (Array.isArray(r.checkIds) ? r.checkIds : []).filter((id): id is string => typeof id === 'string' && ids.has(id))
  }))
}
