import { normalizeActions } from './actionTree'
import { CHECKS_FORMAT, normalizeChecks, normalizePrograms, uniqueName, type Catalog } from './checkTree'
import { normalizeFunctions, programActions } from './functionTree'
import type { Action, Check, JsFunction, Program } from './types'

/** What the import dialog has ticked. Custom actions are listed with actions. */
export interface ImportPick {
  programs: string[]
  checks: string[]
  actions: string[]
  functions: string[]
}

export interface ParsedCatalog {
  catalog: Catalog
  /** Invalid entries that were skipped while reading the file. */
  skipped: string[]
}

const emptyPick = (): ImportPick => ({ programs: [], checks: [], actions: [], functions: [] })

const asSet = (ids: string[]): Set<string> => new Set(ids)

/** Reads a catalog JSON file (current or older format). Throws if it is not a catalog. */
export function parseCatalogText(text: string): ParsedCatalog {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('This file is not valid JSON.')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('This file is not a Corral catalog.')
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.programs) && !Array.isArray(r.checks) && !Array.isArray(r.actions) && !Array.isArray(r.functions)) {
    throw new Error('This file has no programs, checks or actions.')
  }
  const skipped: string[] = []
  const checks = normalizeChecks(Array.isArray(r.checks) ? r.checks : [], (msg) => skipped.push(msg))
  const actions = normalizeActions(r.actions, (msg) => skipped.push(msg))
  const functions = normalizeFunctions(r.functions, (msg) => skipped.push(msg))
  const programs = normalizePrograms(r.programs, checks, programActions({ actions, functions }))
  if (checks.length + actions.length + functions.length + programs.length === 0) {
    throw new Error('This file has no programs, checks or actions.')
  }
  return { catalog: { programs, checks, actions, functions }, skipped }
}

/** JSON written by Export (same shape as `corral-catalog.json`). */
export function catalogExportJson(catalog: Catalog): string {
  return JSON.stringify(
    {
      format: CHECKS_FORMAT,
      version: 2,
      programs: catalog.programs,
      checks: catalog.checks,
      actions: catalog.actions,
      functions: catalog.functions
    },
    null,
    2
  )
}

function addCheck(id: string, catalog: Catalog, checks: Set<string>, functions: Set<string>, actions: Set<string>): void {
  if (checks.has(id)) return
  const check = catalog.checks.find((c) => c.id === id)
  if (!check) return
  checks.add(id)
  if (check.fixActionId) addRunnable(check.fixActionId, catalog, checks, functions, actions)
  if (check.kind === 'core') {
    if (check.type === 'function' && check.functionId) functions.add(check.functionId)
    return
  }
  for (const part of check.items) {
    if (part.kind === 'ref') addCheck(part.checkId, catalog, checks, functions, actions)
    else if (part.type === 'function' && part.functionId) functions.add(part.functionId)
  }
}

function addRunnable(
  id: string,
  catalog: Catalog,
  checks: Set<string>,
  functions: Set<string>,
  actions: Set<string>
): void {
  if (catalog.functions.some((f) => f.id === id)) {
    functions.add(id)
    return
  }
  if (actions.has(id)) return
  const action = catalog.actions.find((a) => a.id === id)
  if (!action) return
  actions.add(id)
  for (const step of action.steps) {
    if (step.kind === 'check') addCheck(step.checkId, catalog, checks, functions, actions)
    else if (step.kind === 'call') addRunnable(step.actionId, catalog, checks, functions, actions)
    else if (step.kind === 'fn') functions.add(step.functionId)
  }
}

/** Selected items plus anything they need (group parts, called actions, custom actions, fix actions). */
export function withDependencies(catalog: Catalog, pick: ImportPick): ImportPick {
  const programs = asSet(pick.programs)
  const checks = asSet(pick.checks)
  const actions = asSet(pick.actions)
  const functions = asSet(pick.functions)
  for (const id of programs) {
    const program = catalog.programs.find((p) => p.id === id)
    if (!program) continue
    for (const checkId of program.checkIds) addCheck(checkId, catalog, checks, functions, actions)
    for (const actionId of program.actionIds) addRunnable(actionId, catalog, checks, functions, actions)
  }
  for (const id of [...checks]) addCheck(id, catalog, checks, functions, actions)
  for (const id of [...actions]) addRunnable(id, catalog, checks, functions, actions)
  for (const id of [...functions]) {
    if (!catalog.functions.some((f) => f.id === id)) functions.delete(id)
  }
  return {
    programs: [...programs],
    checks: [...checks],
    actions: [...actions],
    functions: [...functions]
  }
}

export function pickAll(catalog: Catalog): ImportPick {
  return {
    programs: catalog.programs.map((p) => p.id),
    checks: catalog.checks.map((c) => c.id),
    actions: catalog.actions.map((a) => a.id),
    functions: catalog.functions.map((f) => f.id)
  }
}

export const emptyImportPick = emptyPick

const clone = <T>(value: T): T => structuredClone(value)

/**
 * Adds the picked items to `existing`. Same id already present is left as it is.
 * A new id whose name is taken gets a unique name. References stay on the original ids.
 */
export function mergeImport(existing: Catalog, incoming: Catalog, pick: ImportPick): Catalog {
  const want = withDependencies(incoming, pick)
  const checks = [...existing.checks]
  const actions = [...existing.actions]
  const functions = [...existing.functions]
  const programs = [...existing.programs]
  const checkIds = new Set(checks.map((c) => c.id))
  const actionIds = new Set(actions.map((a) => a.id))
  const functionIds = new Set(functions.map((f) => f.id))
  const programIds = new Set(programs.map((p) => p.id))
  const checkNames = new Set(checks.map((c) => c.name))
  const actionNames = new Set([...actions.map((a) => a.name), ...functions.map((f) => f.name)])
  const programNames = new Set(programs.map((p) => p.name))

  const takeCheck = (c: Check): void => {
    if (checkIds.has(c.id) || !want.checks.includes(c.id)) return
    const next = clone(c)
    next.name = uniqueName(next.name, checkNames)
    checkNames.add(next.name)
    checkIds.add(next.id)
    checks.push(next)
  }
  const takeFunction = (f: JsFunction): void => {
    if (functionIds.has(f.id) || !want.functions.includes(f.id)) return
    const next = clone(f)
    next.name = uniqueName(next.name, actionNames)
    actionNames.add(next.name)
    functionIds.add(next.id)
    functions.push(next)
  }
  const takeAction = (a: Action): void => {
    if (actionIds.has(a.id) || !want.actions.includes(a.id)) return
    const next = clone(a)
    next.name = uniqueName(next.name, actionNames)
    actionNames.add(next.name)
    actionIds.add(next.id)
    actions.push(next)
  }
  const takeProgram = (p: Program): void => {
    if (programIds.has(p.id) || !want.programs.includes(p.id)) return
    const next = clone(p)
    next.name = uniqueName(next.name, programNames)
    programNames.add(next.name)
    programIds.add(next.id)
    programs.push(next)
  }

  for (const f of incoming.functions) takeFunction(f)
  for (const c of incoming.checks) takeCheck(c)
  for (const a of incoming.actions) takeAction(a)
  for (const p of incoming.programs) takeProgram(p)

  // Drop program links that still point at something that was not imported and is not already here.
  const knownChecks = new Set(checks.map((c) => c.id))
  const knownRun = new Set([...actions.map((a) => a.id), ...functions.map((f) => f.id)])
  return {
    checks,
    actions,
    functions,
    programs: programs.map((p) => ({
      ...p,
      checkIds: p.checkIds.filter((id) => knownChecks.has(id)),
      actionIds: p.actionIds.filter((id) => knownRun.has(id))
    }))
  }
}

export function alreadyPresent(existing: Catalog, incomingId: string, kind: 'program' | 'check' | 'action' | 'function'): boolean {
  if (kind === 'program') return existing.programs.some((p) => p.id === incomingId)
  if (kind === 'check') return existing.checks.some((c) => c.id === incomingId)
  if (kind === 'action') return existing.actions.some((a) => a.id === incomingId)
  return existing.functions.some((f) => f.id === incomingId)
}

export function importCounts(existing: Catalog, incoming: Catalog, pick: ImportPick): {
  programs: number
  checks: number
  actions: number
} {
  const want = withDependencies(incoming, pick)
  return {
    programs: want.programs.filter((id) => !alreadyPresent(existing, id, 'program')).length,
    checks: want.checks.filter((id) => !alreadyPresent(existing, id, 'check')).length,
    actions:
      want.actions.filter((id) => !alreadyPresent(existing, id, 'action')).length +
      want.functions.filter((id) => !alreadyPresent(existing, id, 'function')).length
  }
}

/** Used by the import dialog so a group can show how many parts it has. */
export function checkDetail(check: Check, catalog: Catalog): string {
  if (check.kind === 'group') return `${check.items.length} part${check.items.length === 1 ? '' : 's'}`
  if (check.type === 'function') {
    const fn = catalog.functions.find((f) => f.id === check.functionId)
    return fn ? `Custom action · ${fn.name}` : 'Custom action'
  }
  if (check.type === 'script') return 'Custom check'
  return check.path || check.type
}

export function programDetail(program: Program, catalog: Catalog): string {
  const checks = program.checkIds.filter((id) => catalog.checks.some((c) => c.id === id)).length
  const actions = program.actionIds.filter(
    (id) => catalog.actions.some((a) => a.id === id) || catalog.functions.some((f) => f.id === id)
  ).length
  const bits = [
    checks ? `${checks} check${checks === 1 ? '' : 's'}` : '',
    actions ? `${actions} action${actions === 1 ? '' : 's'}` : ''
  ].filter(Boolean)
  return bits.join(' · ') || 'Empty'
}

export function actionDetail(action: Action): string {
  return `${action.steps.length} step${action.steps.length === 1 ? '' : 's'}`
}
