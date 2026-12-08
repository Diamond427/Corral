import { indexChecks, isObject, newId, normalizeArgs, str, uniqueName, type Catalog, type Raw } from './checkTree'
import type {
  Action,
  ActionParam,
  ActionStep,
  Check,
  CoreAction,
  CoreActionType,
  FunctionStep,
  JsFunction,
  Program
} from './types'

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

export function actionUsers(id: string, catalog: Catalog): { actions: Action[]; programs: Program[]; fixes: Check[] } {
  return {
    actions: catalog.actions.filter((a) => a.steps.some((s) => s.kind === 'call' && s.actionId === id)),
    programs: catalog.programs.filter((p) => p.actionIds.includes(id)),
    fixes: catalog.checks.filter((c) => c.fixActionId === id)
  }
}

/** Checks no longer offer `id` (an action or custom action) as their fix. */
export const withoutFix = (checks: Check[], id: string): Check[] =>
  checks.map((c) => (c.fixActionId === id ? { ...c, fixActionId: undefined } : c))

/** Removes an action, every call to it and its use as a fix. */
export function withoutAction(catalog: Catalog, id: string): Catalog {
  return {
    ...catalog,
    checks: withoutFix(catalog.checks, id),
    actions: catalog.actions
      .filter((a) => a.id !== id)
      .map((a) => ({ ...a, steps: a.steps.filter((s) => s.kind !== 'call' || s.actionId !== id) })),
    programs: catalog.programs.map((p) => ({ ...p, actionIds: p.actionIds.filter((x) => x !== id) }))
  }
}

export type FlatStep =
  | { label: string; action: CoreAction }
  | { label: string; check: Check }
  | { label: string; fn: FunctionStep }

export function functionStepLabel(step: FunctionStep, functions: JsFunction[]): string {
  if (step.name.trim()) return step.name
  return functions.find((f) => f.id === step.functionId)?.name ?? '(deleted custom action)'
}

/** The steps to run in order, with called actions expanded. A call that would loop is left out. */
export function flattenAction(action: Action, catalog: Catalog, seen = new Set<string>(), prefix = ''): FlatStep[] {
  if (seen.has(action.id)) return []
  const inner = new Set(seen).add(action.id)
  const checks = indexChecks(catalog.checks)
  const actions = indexActions(catalog.actions)
  const out: FlatStep[] = []
  for (const step of action.steps) {
    if (step.kind === 'do') out.push({ label: prefix + coreActionLabel(step), action: step })
    else if (step.kind === 'fn') out.push({ label: prefix + functionStepLabel(step, catalog.functions), fn: step })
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

// ---------- parameters ----------

export const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Already replaced in local paths, so they cannot be parameter names. */
export const RESERVED_PARAMS = ['device', 'date']

export const paramLabel = (p: ActionParam): string => p.label.trim() || p.name

export const paramsText = (values: Record<string, string>): string =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join('  ')

/** The parameters to ask for: the action's own, then those of the actions it calls. A name used twice is asked once. */
export function actionParams(action: Action, catalog: Pick<Catalog, 'actions'>, seen = new Set<string>()): ActionParam[] {
  if (seen.has(action.id)) return []
  seen.add(action.id)
  const index = indexActions(catalog.actions)
  const all = [...(action.params ?? [])]
  for (const step of action.steps) {
    const called = step.kind === 'call' ? index.get(step.actionId) : undefined
    if (called) all.push(...actionParams(called, catalog, seen))
  }
  const names = new Set<string>()
  return all.filter((p) => !names.has(p.name) && !!names.add(p.name))
}

/** Replaces `{name}` for each name in `values`; other braces (shell `${VAR}`, awk `{print}`) are left alone. */
export function fillParams(text: string, values: Record<string, string>): string {
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? values[name] : match
  )
}

export function fillStep(step: CoreAction, values: Record<string, string>): CoreAction {
  const fill = (s: string | undefined): string | undefined => (s === undefined ? s : fillParams(s, values))
  return { ...step, command: fill(step.command), localPath: fill(step.localPath), remotePath: fill(step.remotePath) }
}

export function paramProblem(params: ActionParam[], reserved: readonly string[] = RESERVED_PARAMS): string | null {
  const names = new Set<string>()
  for (const [i, p] of params.entries()) {
    const name = p.name.trim()
    if (!name) return `Parameter ${i + 1}: enter a name.`
    if (!PARAM_NAME.test(name)) return `Parameter "${name}": use only letters, digits and _, not starting with a digit.`
    if (reserved.includes(name)) return `Parameter "${name}": the name is already taken by something built in; choose another.`
    if (names.has(name)) return `Two parameters are called "${name}".`
    names.add(name)
  }
  return null
}

// ---------- validation ----------

export function normalizeParams(raw: unknown, where: string, reserved?: readonly string[]): ActionParam[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const params = raw.filter(isObject).map(
    (r): ActionParam => ({
      id: str(r, 'id') || newId(),
      name: str(r, 'name').trim(),
      label: str(r, 'label'),
      default: str(r, 'default') || undefined,
      required: r.required === true || undefined
    })
  )
  const problem = paramProblem(params, reserved)
  if (problem) throw new Error(`${where}: ${problem}`)
  return params
}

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
  const timeout = typeof r.timeoutSec === 'number' && r.timeoutSec > 0 ? Math.round(r.timeoutSec) : undefined
  if (r.kind === 'fn') {
    if (!str(r, 'functionId')) throw new Error(`${where}: function step has no function`)
    return { kind: 'fn', id, name: str(r, 'name'), functionId: str(r, 'functionId'), args: normalizeArgs(r.args), timeoutSec: timeout }
  }
  const type = r.type as CoreActionType
  if (r.kind !== 'do' || !TYPES.includes(type)) throw new Error(`${where}: unknown step "${String(r.type ?? r.kind)}"`)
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
      const params = normalizeParams(r.params, `${where} › ${name}`)
      names.add(name)
      out.push({
        id: str(r, 'id') || newId(),
        name,
        confirm: r.confirm === true || undefined,
        common: r.common === true || undefined,
        params,
        steps
      })
    } catch (err) {
      onError((err as Error).message)
    }
  })
  return out
}

/** Drops steps that point at checks, actions or functions that no longer exist. */
export function withoutDangling(actions: Action[], checks: Check[], functions: JsFunction[]): Action[] {
  const checkIds = new Set(checks.map((c) => c.id))
  const actionIds = new Set(actions.map((a) => a.id))
  const functionIds = new Set(functions.map((f) => f.id))
  return actions.map((a) => ({
    ...a,
    steps: a.steps.filter((s) =>
      s.kind === 'check'
        ? checkIds.has(s.checkId)
        : s.kind === 'call'
          ? actionIds.has(s.actionId)
          : s.kind === 'fn'
            ? functionIds.has(s.functionId)
            : true
    )
  }))
}
