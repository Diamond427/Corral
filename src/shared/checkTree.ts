import type { AppConfig, Check, CheckPart, CheckResult, CheckState, CoreCheck, CoreType, DeviceConfig, Program } from './types'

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

/** Every core check inside `check`, following included checks. A check that includes itself is not followed again. */
export function leaves(check: Check, index: CheckIndex, path: string[] = [], seen = new Set<string>()): Leaf[] {
  if (seen.has(check.id)) return []
  const inner = new Set(seen).add(check.id)
  const out: Leaf[] = []
  for (const part of check.items) {
    if (part.kind === 'core') {
      out.push({ core: part, path })
      continue
    }
    const child = index.get(part.checkId)
    if (child) out.push(...leaves(child, index, [...path, child.name], inner))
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
  return !!check?.items.some((p) => p.kind === 'ref' && reaches(p.checkId, toId, index, seen))
}

export function usersOf(id: string, checks: Check[], programs: Program[]): { checks: Check[]; programs: Program[] } {
  return {
    checks: checks.filter((c) => c.items.some((p) => p.kind === 'ref' && p.checkId === id)),
    programs: programs.filter((p) => p.checkIds.includes(id))
  }
}

/** The given checks plus everything they include, each once. */
export function closure(rootIds: string[], index: CheckIndex): Check[] {
  const out = new Map<string, Check>()
  const visit = (id: string): void => {
    const check = index.get(id)
    if (!check || out.has(id)) return
    out.set(id, check)
    for (const p of check.items) if (p.kind === 'ref') visit(p.checkId)
  }
  rootIds.forEach(visit)
  return [...out.values()]
}

export function cloneCheck(check: Check, name: string): Check {
  return { ...check, id: newId(), name, items: check.items.map((p) => ({ ...p, id: newId() })) }
}

export function uniqueName(name: string, taken: Iterable<string>): string {
  const names = new Set(taken)
  if (!names.has(name)) return name
  for (let i = 2; ; i++) if (!names.has(`${name} (${i})`)) return `${name} (${i})`
}

// ---------- JSON files ----------

export const EXPORT_FORMAT = 'jetson-manager/checks'

export function exportChecks(rootIds: string[], checks: Check[]): string {
  const file = { format: EXPORT_FORMAT, version: 2, roots: rootIds, checks: closure(rootIds, indexChecks(checks)) }
  return JSON.stringify(file, null, 2)
}

/** Reads an export file (this version or the older nested-group format). Throws a readable message on bad input. */
export function parseChecksFile(text: string): Check[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  const obj = data as { format?: string; checks?: unknown; items?: unknown }
  let raw: unknown = data
  if (obj && typeof obj === 'object' && obj.format === EXPORT_FORMAT) raw = obj.checks ?? obj.items
  const checks = normalizeChecks(Array.isArray(raw) ? raw : [raw], (msg) => {
    throw new Error(msg)
  })
  if (checks.length === 0) throw new Error('The file contains no checks.')
  return checks
}

/**
 * Adds imported checks. A check already present with identical content is reused; an id clash with different
 * content gets a fresh id, so results and links never mix up two different checks.
 */
export function mergeImported(existing: Check[], incoming: Check[]): { checks: Check[]; added: number; reused: number } {
  const byId = indexChecks(existing)
  const partIds = new Set(existing.flatMap((c) => c.items.map((p) => p.id)))
  const names = new Set(existing.map((c) => c.name))
  const idMap = new Map<string, string>()
  const added: Check[] = []
  let reused = 0
  for (const c of incoming) {
    const same = byId.get(c.id)
    if (same && JSON.stringify(same) === JSON.stringify(c)) {
      idMap.set(c.id, c.id)
      reused++
      continue
    }
    const id = same ? newId() : c.id
    idMap.set(c.id, id)
    const name = uniqueName(c.name, names)
    names.add(name)
    added.push({ ...c, id, name })
  }
  for (const c of added) {
    c.items = c.items.map((p): CheckPart => {
      const id = partIds.has(p.id) ? newId() : p.id
      partIds.add(id)
      return p.kind === 'ref' ? { ...p, id, checkId: idMap.get(p.checkId) ?? p.checkId } : { ...p, id }
    })
  }
  return { checks: [...existing, ...added], added: added.length, reused }
}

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

function isCurrentFormat(r: Raw): boolean {
  return (
    r.kind === undefined &&
    Array.isArray(r.items) &&
    r.items.every((p) => isObject(p) && (p.kind === 'core' || p.kind === 'ref'))
  )
}

function normalizeCheck(r: Raw, where: string): Check {
  const name = str(r, 'name')
  const items = (r.items as Raw[]).map((p, i): CheckPart => {
    const at = `${where} › ${name || 'check'} #${i + 1}`
    if (p.kind === 'core') return normalizeCore(p, at)
    if (!str(p, 'checkId')) throw new Error(`${at}: included check has no id`)
    return { kind: 'ref', id: str(p, 'id') || newId(), checkId: str(p, 'checkId') }
  })
  return { id: str(r, 'id') || newId(), name, items }
}

/** Older versions had single checks and nested groups; sub-groups become their own checks, included by reference. */
function migrateLegacy(r: Raw, where: string): Check[] {
  const name = str(r, 'name')
  const id = str(r, 'id') || newId()
  const isGroup = r.kind === 'group' || (r.kind === undefined && Array.isArray(r.items))
  if (!isGroup) return [{ id, name, items: [{ ...normalizeCore(r, where), id: `${id}-core`, name: '' }] }]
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
  return [{ id, name, items }, ...out]
}

/** Validates checks from config.json or an import file, migrating the older format. */
export function normalizeChecks(raw: unknown[], onError: (message: string) => void): Check[] {
  const out: Check[] = []
  raw.forEach((r, i) => {
    const where = `check ${i + 1}`
    try {
      if (!isObject(r)) throw new Error(`${where}: not an object`)
      out.push(...(isCurrentFormat(r) ? [normalizeCheck(r, where)] : migrateLegacy(r, where)))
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
    description: str(r, 'description') || undefined,
    checkIds: (Array.isArray(r.checkIds) ? r.checkIds : []).filter((id): id is string => typeof id === 'string' && ids.has(id))
  }))
}
