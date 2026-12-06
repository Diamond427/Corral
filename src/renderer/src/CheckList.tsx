import {
  coreLabel,
  deviceChecks,
  deviceCores,
  indexChecks,
  leaves,
  programOf,
  uniqueLeaves,
  verdictOf,
  type CheckIndex,
  type CheckSource,
  type Verdict
} from '../../shared/checkTree'
import { EditIcon } from './icons'
import type { Check, CheckResult, DeviceChecks, DeviceConfig } from '../../shared/types'

export function overall(source: CheckSource, device: DeviceConfig, results?: DeviceChecks): Verdict {
  return verdictOf(deviceCores(source, device), resultMap(results))
}

export function summaryText(source: CheckSource, device: DeviceConfig, results?: DeviceChecks): string {
  if (!programOf(source, device)) return 'No program'
  const cores = deviceCores(source, device)
  if (cores.length === 0) return 'No checks'
  const byId = resultMap(results)
  const states = cores.map((c) => byId.get(c.id)?.state)
  if (states.includes('running')) return 'Checking…'
  if (states.every((s) => s === undefined)) return 'Not run'
  return `${states.filter((s) => s === 'pass').length}/${cores.length} passed`
}

function resultMap(results?: DeviceChecks): Map<string, CheckResult> {
  return new Map(results?.results.map((r) => [r.checkId, r]))
}

const ICON: Record<string, string> = { pass: '✓', fail: '✗', error: '!', running: '…' }

interface Props {
  source: CheckSource
  device: DeviceConfig
  results?: DeviceChecks
  /** Expert mode: rows get an edit button (and open on double-click) for their check, or for the group they belong to. */
  onInspect?(checkId: string): void
}

type Inspect = ((checkId: string) => void) | undefined

export default function CheckList({ source, device, results, onInspect }: Props): React.JSX.Element {
  const program = programOf(source, device)
  if (!program) return <div className="muted small">No program</div>
  const checks = deviceChecks(source, device)
  if (checks.length === 0) return <div className="muted small">{program.name} has no checks yet.</div>
  const index = indexChecks(source.checks)
  const byId = resultMap(results)
  return (
    <ul className="check-list">
      {checks.map((check) => (
        <TreeRow key={check.id} check={check} index={index} byId={byId} depth={0} seen={new Set()} onInspect={onInspect} />
      ))}
    </ul>
  )
}

function Row(props: {
  state: string
  name: string
  message?: string
  title?: string
  depth?: number
  group?: boolean
  inspect?(): void
}) {
  const { state, name, message, title, depth = 0, group, inspect } = props
  return (
    <li
      className={`check ${state} ${group ? 'group' : ''} ${inspect ? 'inspectable' : ''}`}
      title={title}
      style={{ paddingLeft: depth * 14 }}
      onDoubleClick={inspect}
    >
      <span className="check-icon">{ICON[state] ?? '–'}</span>
      <span className="check-name">{name}</span>
      {message && state !== 'running' && <span className="check-msg">{message}</span>}
      {inspect && (
        <button className="icon-button inspect-button" title="Edit this check" aria-label="Edit this check" onClick={inspect}>
          <EditIcon size={14} />
        </button>
      )}
    </li>
  )
}

function leafRow(r: CheckResult | undefined, name: string, depth: number, inspect?: () => void, key?: string): React.JSX.Element {
  return (
    <Row
      key={key}
      state={r?.state ?? 'none'}
      name={name}
      message={r?.message}
      title={r?.actual ? `Actual: ${r.actual}` : undefined}
      depth={depth}
      inspect={inspect}
    />
  )
}

/** A group of exactly one core check reads better as a single line under the group's name. */
function soleCore(check: Check) {
  if (check.kind === 'core') return check
  return check.items.length === 1 && check.items[0].kind === 'core' ? check.items[0] : undefined
}

function TreeRow(props: {
  check: Check
  index: CheckIndex
  byId: Map<string, CheckResult>
  depth: number
  seen: Set<string>
  onInspect: Inspect
}) {
  const { check, index, byId, depth, seen, onInspect } = props
  const inspect = onInspect && (() => onInspect(check.id))
  const sole = soleCore(check)
  if (sole) return leafRow(byId.get(sole.id), check.name, depth, inspect)
  if (check.kind === 'core') return null
  const inner = new Set(seen).add(check.id)
  const cores = uniqueLeaves(leaves(check, index)).map((l) => l.core)
  return (
    <>
      <Row state={verdictOf(cores, byId)} name={check.name} depth={depth} group inspect={inspect} />
      {check.items.map((part) => {
        if (part.kind === 'core') return leafRow(byId.get(part.id), coreLabel(part), depth + 1, inspect, part.id)
        const child = index.get(part.checkId)
        if (!child || inner.has(child.id)) return null
        return (
          <TreeRow key={part.id} check={child} index={index} byId={byId} depth={depth + 1} seen={inner} onInspect={onInspect} />
        )
      })}
    </>
  )
}
