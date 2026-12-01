import { indexChecks, isObject, newId, str, uniqueName, type Catalog, type Raw } from './checkTree'
import type { Action, ActionStep, Check, CoreAction, CoreActionType, Program } from './types'

export type ActionIndex = Map<string, Action>

export const indexActions = (actions: Action[]): ActionIndex => new Map(actions.map((a) => [a.id, a]))

export const ACTION_LABEL: Record<CoreActionType, string> = { upload: 'Upload', command: 'Run command', download: 'Download' }

export const DEFAULT_COMMAND_TIMEOUT_SEC = 600

export function coreActionLabel(a: CoreAction): string {
  if (a.name.trim()) return a.name
  if (a.type === 'command') return a.command?.trim().split('\n')[0] || 'Run command'
  if (a.type === 'upload') return `Upload ${a.localPath || '(nothing)'} → ${a.remotePath || '?'}`
  return `Download ${a.remotePath || '(nothing)'} → ${a.localPath || '?'}`
}

/** Whether `fromId` is `toId` or calls it at any depth. Calling `fromId` from `toId` would then loop. */
export function reachesAction(fromId: string, toId: string, index: ActionIndex, seen = new Set<string>()): boolean {
  if (fromId === toId) return true
  if (seen.has(fromId)) return false
  seen.add(fromId)
  return !!index.get(fromId)?.steps.some((s) => s.kind === 'call' && reachesAction(s.actionId, toId, index, seen))
}

export function actionUsers(id: string, catalog: Catalog): { actions: Action[]; programs: Program[] } {
  return {
    actions: catalog.actions.filter((a) => a.steps.some((s) => s.kind === 'call' && s.actionId === id)),
    programs: catalog.programs.filter((p) => p.actionIds.includes(id))
  }
}

/** Removes an action and every call to it. */
export function withoutAction(catalog: Catalog, id: string): Catalog {
  return {
    checks: catalog.checks,
    actions: catalog.actions
      .filter((a) => a.id !== id)
      .map((a) => ({ ...a, steps: a.steps.filter((s) => s.kind !== 'call' || s.actionId !== id) })),
    programs: catalog.programs.map((p) => ({ ...p, actionIds: p.actionIds.filter((x) => x !== id) }))
  }
}

export type FlatStep = { label: string; action: CoreAction } | { label: string; check: Check }

/** The steps to run in order, with called actions expanded. A call that would loop is left out. */
export function flattenAction(action: Action, catalog: Catalog, seen = new Set<string>(), prefix = ''): FlatStep[] {
  if (seen.has(action.id)) return []
  const inner = new Set(seen).add(action.id)
  const checks = indexChecks(catalog.checks)
  const actions = indexActions(catalog.actions)
  const out: FlatStep[] = []
  for (const step of action.steps) {
    if (step.kind === 'do') out.push({ label: prefix + coreActionLabel(step), action: step })
    else if (step.kind === 'check') {
      const check = checks.get(step.checkId)
      if (check) out.push({ label: `${prefix}Check ${check.name}`, check })
    } else {
      const called = actions.get(step.actionId)
      if (called) out.push(...flattenAction(called, catalog, inner, `${prefix}${called.name} › `))
    }
  }
  return out
}

// ---------- validation ----------

const TYPES: CoreActionType[] = ['upload', 'command', 'download']

function normalizeStep(r: Raw, where: string): ActionStep {
  const id = str(r, 'id') || newId()
  if (r.kind === 'check') {
    if (!str(r, 'checkId')) throw new Error(`${where}: check step has no check`)
    return { kind: 'check', id, checkId: str(r, 'checkId') }
  }
  if (r.kind === 'call') {
    if (!str(r, 'actionId')) throw new Error(`${where}: action step has no action`)
    return { kind: 'call', id, actionId: str(r, 'actionId') }
  }
  const type = r.type as CoreActionType
  if (r.kind !== 'do' || !TYPES.includes(type)) throw new Error(`${where}: unknown step "${String(r.type ?? r.kind)}"`)
  const timeout = typeof r.timeoutSec === 'number' && r.timeoutSec > 0 ? Math.round(r.timeoutSec) : undefined
  return {
    kind: 'do',
    id,
    name: str(r, 'name'),
    type,
    localPath: type === 'command' ? undefined : str(r, 'localPath'),
    remotePath: type === 'command' ? undefined : str(r, 'remotePath'),
    command: type === 'command' ? str(r, 'command') : undefined,
    sudo: r.sudo === true || undefined,
    timeoutSec: type === 'command' ? timeout : undefined
  }
}

export function normalizeActions(raw: unknown, onError: (message: string) => void): Action[] {
  if (!Array.isArray(raw)) return []
  const out: Action[] = []
  const names = new Set<string>()
  raw.forEach((r, i) => {
    const where = `action ${i + 1}`
    try {
      if (!isObject(r)) throw new Error(`${where}: not an object`)
      const name = uniqueName(str(r, 'name') || 'Unnamed action', names)
      const steps = (Array.isArray(r.steps) ? r.steps : []).map((s, j) => {
        if (!isObject(s)) throw new Error(`${where} › ${name} #${j + 1}: not an object`)
        return normalizeStep(s, `${where} › ${name} #${j + 1}`)
      })
      names.add(name)
      out.push({ id: str(r, 'id') || newId(), name, confirm: r.confirm === true || undefined, steps })
    } catch (err) {
      onError((err as Error).message)
    }
  })
  return out
}

/** Drops steps that point at checks or actions that no longer exist. */
export function withoutDangling(actions: Action[], checks: Check[]): Action[] {
  const checkIds = new Set(checks.map((c) => c.id))
  const actionIds = new Set(actions.map((a) => a.id))
  return actions.map((a) => ({
    ...a,
    steps: a.steps.filter((s) =>
      s.kind === 'check' ? checkIds.has(s.checkId) : s.kind === 'call' ? actionIds.has(s.actionId) : true
    )
  }))
}
