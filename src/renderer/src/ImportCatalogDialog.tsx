import { useMemo, useState } from 'react'
import {
  actionDetail,
  alreadyPresent,
  checkDetail,
  emptyImportPick,
  importCounts,
  pickAll,
  programDetail,
  withDependencies,
  type ImportPick,
  type ParsedCatalog
} from '../../shared/catalogIo'
import type { AppConfig } from '../../shared/types'
import Modal from './Modal'
import { Hint } from './verbose'

interface Props {
  fileName: string
  parsed: ParsedCatalog
  existing: AppConfig
  onClose(): void
  onImport(pick: ImportPick): Promise<void>
}

type Kind = 'program' | 'check' | 'action' | 'function'

const toggleId = (ids: string[], id: string, on: boolean): string[] =>
  on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((x) => x !== id)

export default function ImportCatalogDialog({ fileName, parsed, existing, onClose, onImport }: Props): React.JSX.Element {
  const catalog = parsed.catalog
  const [pick, setPick] = useState<ImportPick>(() => pickAll(catalog))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const effective = useMemo(() => withDependencies(catalog, pick), [catalog, pick])
  const counts = useMemo(() => importCounts(existing, catalog, pick), [existing, catalog, pick])
  const needed = (kind: Kind, id: string): boolean => {
    if (kind === 'program') return false
    const explicit =
      kind === 'check' ? pick.checks.includes(id) : kind === 'action' ? pick.actions.includes(id) : pick.functions.includes(id)
    const implied =
      kind === 'check'
        ? effective.checks.includes(id)
        : kind === 'action'
          ? effective.actions.includes(id)
          : effective.functions.includes(id)
    return implied && !explicit
  }

  const setKind = (kind: Kind, id: string, on: boolean): void => {
    if (alreadyPresent(existing, id, kind)) return
    if (!on && needed(kind, id)) return
    setPick((prev) => {
      if (kind === 'program') return { ...prev, programs: toggleId(prev.programs, id, on) }
      if (kind === 'check') return { ...prev, checks: toggleId(prev.checks, id, on) }
      if (kind === 'action') return { ...prev, actions: toggleId(prev.actions, id, on) }
      return { ...prev, functions: toggleId(prev.functions, id, on) }
    })
  }

  const selectAll = (): void => {
    setPick({
      programs: catalog.programs.filter((p) => !alreadyPresent(existing, p.id, 'program')).map((p) => p.id),
      checks: catalog.checks.filter((c) => !alreadyPresent(existing, c.id, 'check')).map((c) => c.id),
      actions: catalog.actions.filter((a) => !alreadyPresent(existing, a.id, 'action')).map((a) => a.id),
      functions: catalog.functions.filter((f) => !alreadyPresent(existing, f.id, 'function')).map((f) => f.id)
    })
  }

  const canImport = counts.programs + counts.checks + counts.actions > 0

  const submit = async (): Promise<void> => {
    if (!canImport || busy) return
    setBusy(true)
    setError('')
    try {
      await onImport(pick)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Import"
      className="import-dialog"
      onClose={onClose}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          <div className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!canImport || busy} onClick={() => void submit()}>
            {busy ? 'Importing…' : 'Import'}
          </button>
        </>
      }
    >
      <p className="muted small import-file" title={fileName}>
        {fileName}
      </p>
      <Hint>
        <p className="muted small">
          Tick the programs, checks and actions to add. A selected program also brings the checks and actions it uses.
          Items already in this configuration (same id) are left as they are.
        </p>
      </Hint>
      {parsed.skipped.length > 0 && (
        <p className="msg-error small">
          Skipped {parsed.skipped.length} invalid item{parsed.skipped.length === 1 ? '' : 's'}.
        </p>
      )}
      <div className="row import-toolbar">
        <button type="button" onClick={selectAll}>
          Select all
        </button>
        <button type="button" onClick={() => setPick(emptyImportPick())}>
          Select none
        </button>
        <div className="spacer" />
        <span className="muted small">
          {counts.programs} program{counts.programs === 1 ? '' : 's'}, {counts.checks} check
          {counts.checks === 1 ? '' : 's'}, {counts.actions} action{counts.actions === 1 ? '' : 's'}
        </span>
      </div>

      <ImportSection title="Programs" empty="No programs in this file." count={catalog.programs.length}>
        {catalog.programs.map((p) => (
          <ImportRow
            key={p.id}
            name={p.name}
            detail={programDetail(p, catalog)}
            present={alreadyPresent(existing, p.id, 'program')}
            checked={effective.programs.includes(p.id) || alreadyPresent(existing, p.id, 'program')}
            needed={false}
            onChange={(on) => setKind('program', p.id, on)}
          />
        ))}
      </ImportSection>

      <ImportSection title="Checks" empty="No checks in this file." count={catalog.checks.length}>
        {catalog.checks.map((c) => (
          <ImportRow
            key={c.id}
            name={c.name}
            detail={checkDetail(c, catalog)}
            present={alreadyPresent(existing, c.id, 'check')}
            checked={effective.checks.includes(c.id) || alreadyPresent(existing, c.id, 'check')}
            needed={needed('check', c.id)}
            onChange={(on) => setKind('check', c.id, on)}
          />
        ))}
      </ImportSection>

      <ImportSection title="Actions" empty="No actions in this file." count={catalog.actions.length + catalog.functions.length}>
        {catalog.actions.map((a) => (
          <ImportRow
            key={a.id}
            name={a.name}
            detail={actionDetail(a)}
            present={alreadyPresent(existing, a.id, 'action')}
            checked={effective.actions.includes(a.id) || alreadyPresent(existing, a.id, 'action')}
            needed={needed('action', a.id)}
            onChange={(on) => setKind('action', a.id, on)}
          />
        ))}
        {catalog.functions.map((f) => (
          <ImportRow
            key={f.id}
            name={f.name}
            detail="Custom action"
            present={alreadyPresent(existing, f.id, 'function')}
            checked={effective.functions.includes(f.id) || alreadyPresent(existing, f.id, 'function')}
            needed={needed('function', f.id)}
            onChange={(on) => setKind('function', f.id, on)}
          />
        ))}
      </ImportSection>
    </Modal>
  )
}

function ImportSection(props: { title: string; empty: string; count: number; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="import-section">
      <h4 className="dialog-section">{props.title}</h4>
      {props.count === 0 ? <div className="muted small">{props.empty}</div> : <div className="import-list">{props.children}</div>}
    </section>
  )
}

function ImportRow(props: {
  name: string
  detail: string
  present: boolean
  checked: boolean
  needed: boolean
  onChange(on: boolean): void
}): React.JSX.Element {
  return (
    <label className={`import-row ${props.present ? 'present' : ''}`}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.present || props.needed}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span className="import-name" title={props.name}>
        {props.name}
      </span>
      <span className="muted small import-detail" title={props.detail}>
        {props.detail}
      </span>
      {props.present && <span className="badge">Already present</span>}
      {props.needed && !props.present && <span className="badge">Needed</span>}
    </label>
  )
}
