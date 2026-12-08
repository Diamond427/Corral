import { normalizeParams, paramLabel, paramProblem, withoutFix } from './actionTree'
import { isObject, newId, str, uniqueName, withoutCheck, type Catalog } from './checkTree'
import type { Action, AppConfig, Check, CheckGroup, CoreCheck, DeviceConfig, JsFunction, Program } from './types'

// A JsFunction is shown to the user as a "custom action": JavaScript that can be a program button, a step of an
// action, or a check.

/** Time limit in a check, and the default elsewhere unless the custom action sets its own. */
export const FUNCTION_TIMEOUT_SEC = 120

/** Passed to the code next to the parameters. */
export const FUNCTION_GLOBALS = ['args', 'device', 'log', 'sleep', 'quote', 'console'] as const

const JS_RESERVED = (
  'await break case catch class const continue debugger default delete do else enum export extends false finally ' +
  'for function if implements import in instanceof interface let new null package private protected public return ' +
  'static super switch this throw true try typeof var void while with yield arguments eval undefined NaN Infinity'
).split(' ')

export const RESERVED_FUNCTION_PARAMS: readonly string[] = [...FUNCTION_GLOBALS, ...JS_RESERVED]

export const indexFunctions = (functions: JsFunction[]): Map<string, JsFunction> => new Map(functions.map((f) => [f.id, f]))

export const functionParamProblem = (fn: JsFunction): string | null => paramProblem(fn.params ?? [], RESERVED_FUNCTION_PARAMS)

export const signature = (fn: JsFunction): string => `${fn.name}(${(fn.params ?? []).map((p) => p.name).join(', ')})`

/** `name(file="a.bin", count="3")`, leaving out arguments that use the default. */
export function callText(fn: JsFunction | undefined, args: Record<string, string> = {}): string {
  if (!fn) return '(deleted custom action)'
  const given = (fn.params ?? []).filter((p) => args[p.name]).map((p) => `${p.name}=${JSON.stringify(args[p.name])}`)
  return `${fn.name}(${given.join(', ')})`
}

/** The value of every parameter: the argument, else the default. Throws if a required one ends up empty. */
export function resolveArgs(fn: JsFunction, args: Record<string, string> = {}): Record<string, string> {
  const values: Record<string, string> = {}
  for (const p of fn.params ?? []) {
    const value = args[p.name] ? args[p.name] : (p.default ?? '')
    if (p.required && !value.trim()) throw new Error(`${fn.name}: enter a value for ${paramLabel(p)}.`)
    values[p.name] = value
  }
  return values
}

/** The first required parameter left without a value or default, for validation in editors. */
export function missingArg(fn: JsFunction, args: Record<string, string> = {}): string | null {
  const p = (fn.params ?? []).find((x) => x.required && !args[x.name]?.trim() && !x.default?.trim())
  return p ? paramLabel(p) : null
}

const usesFn = (core: CoreCheck, id: string): boolean => core.type === 'function' && core.functionId === id

/** A custom action as a program button: one step calling it, with its parameters asked for when it runs. */
export function asAction(fn: JsFunction): Action {
  const args = Object.fromEntries((fn.params ?? []).map((p) => [p.name, `{${p.name}}`]))
  return {
    id: fn.id,
    name: fn.name,
    common: fn.common,
    params: fn.params,
    steps: [{ kind: 'fn', id: `${fn.id}:run`, name: fn.name, functionId: fn.id, args, timeoutSec: fn.timeoutSec }]
  }
}

/** Everything a program can show as a button: actions, then custom actions. */
export const programActions = (catalog: Pick<Catalog, 'actions' | 'functions'>): Action[] => [
  ...catalog.actions,
  ...catalog.functions.map(asAction)
]

/**
 * Actions shown on a device: its program's buttons, then any marked common (each once). Works with no program.
 */
export function deviceActions(config: AppConfig, device: DeviceConfig): Action[] {
  const byId = new Map(programActions(config).map((a) => [a.id, a]))
  const program = device.programId ? config.programs.find((p) => p.id === device.programId) : undefined
  const seen = new Set<string>()
  const out: Action[] = []
  const add = (id: string): void => {
    const a = byId.get(id)
    if (!a || seen.has(id)) return
    seen.add(id)
    out.push(a)
  }
  for (const id of program?.actionIds ?? []) add(id)
  for (const a of config.actions) if (a.common) add(a.id)
  for (const f of config.functions) if (f.common) add(f.id)
  return out
}

export function functionUsers(id: string, catalog: Catalog): { checks: Check[]; actions: Action[]; programs: Program[] } {
  return {
    checks: catalog.checks.filter(
      (c) =>
        c.fixActionId === id ||
        (c.kind === 'core' ? usesFn(c, id) : c.items.some((p) => p.kind === 'core' && usesFn(p, id)))
    ),
    actions: catalog.actions.filter((a) => a.steps.some((s) => s.kind === 'fn' && s.functionId === id)),
    programs: catalog.programs.filter((p) => p.actionIds.includes(id))
  }
}

/** Removes a custom action, the checks that are only a call to it, its parts in groups, its steps and its buttons. */
export function withoutFunction(catalog: Catalog, id: string): Catalog {
  let next: Catalog = {
    ...catalog,
    functions: catalog.functions.filter((f) => f.id !== id),
    actions: catalog.actions.map((a) => ({ ...a, steps: a.steps.filter((s) => s.kind !== 'fn' || s.functionId !== id) })),
    programs: catalog.programs.map((p) => ({ ...p, actionIds: p.actionIds.filter((x) => x !== id) })),
    checks: withoutFix(catalog.checks, id).map((c): Check =>
      c.kind === 'group' ? ({ ...c, items: c.items.filter((p) => p.kind !== 'core' || !usesFn(p, id)) } as CheckGroup) : c
    )
  }
  for (const c of catalog.checks) if (c.kind === 'core' && usesFn(c, id)) next = withoutCheck(next, c.id)
  return next
}

export function normalizeFunctions(raw: unknown, onError: (message: string) => void): JsFunction[] {
  if (!Array.isArray(raw)) return []
  const out: JsFunction[] = []
  const names = new Set<string>()
  raw.forEach((r, i) => {
    const where = `custom action ${i + 1}`
    try {
      if (!isObject(r)) throw new Error(`${where}: not an object`)
      const name = uniqueName(str(r, 'name').trim() || 'Unnamed custom action', names)
      const params = normalizeParams(r.params, `${where} › ${name}`, RESERVED_FUNCTION_PARAMS)
      names.add(name)
      const timeout = Number(r.timeoutSec)
      out.push({
        id: str(r, 'id') || newId(),
        name,
        description: str(r, 'description') || undefined,
        common: r.common === true || undefined,
        params,
        code: str(r, 'code'),
        timeoutSec: Number.isFinite(timeout) && timeout > 0 ? Math.round(timeout) : undefined
      })
    } catch (err) {
      onError((err as Error).message)
    }
  })
  return out
}
