import { paramLabel } from '../../shared/actionTree'
import { signature } from '../../shared/functionTree'
import type { JsFunction } from '../../shared/types'
import { usePlaceholder } from './verbose'

/** "Custom action" and one row per parameter, inside a `.form-grid`. */
export default function FunctionArgs(props: {
  functions: JsFunction[]
  functionId: string
  args: Record<string, string>
  onChange(patch: { functionId?: string; args: Record<string, string> }): void
  /** Placeholder hint for action steps, where `{param}` works. */
  paramHint?: boolean
  /** Only the parameter rows. */
  hideSelect?: boolean
}): React.JSX.Element {
  const { functions, functionId, args, onChange, paramHint, hideSelect } = props
  const ph = usePlaceholder()
  const fn = functions.find((f) => f.id === functionId)
  const setArg = (name: string, value: string): void => {
    const next = { ...args }
    if (value) next[name] = value
    else delete next[name]
    onChange({ args: next })
  }

  const rows = (fn?.params ?? []).map((p) => (
    <FieldRow key={p.id} label={paramLabel(p) || 'parameter'} required={p.required}>
      <input
        className="mono"
        placeholder={p.default ? `${p.default}  (default)` : paramHint ? ph(`e.g. {${p.name}} or a value`, '') : ''}
        value={args[p.name] ?? ''}
        onChange={(e) => setArg(p.name, e.target.value)}
      />
    </FieldRow>
  ))
  if (hideSelect) return <>{rows}</>

  return (
    <>
      <label>Custom action</label>
      {functions.length === 0 ? (
        <span className="muted small">No custom actions yet. Add one on the Actions page (+, type Custom action).</span>
      ) : (
        <select value={fn ? fn.id : ''} onChange={(e) => onChange({ functionId: e.target.value, args: {} })}>
          {!fn && <option value="">{functionId ? '(deleted custom action)' : 'Choose a custom action…'}</option>}
          {functions.map((f) => (
            <option key={f.id} value={f.id}>
              {signature(f)}
            </option>
          ))}
        </select>
      )}
      {fn?.description && (
        <>
          <span />
          <span className="muted small">{fn.description}</span>
        </>
      )}
      {rows}
    </>
  )
}

function FieldRow(props: { label: string; required?: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <label title={props.label}>
        {props.label}
        {props.required && <span className="required"> *</span>}
      </label>
      {props.children}
    </>
  )
}
