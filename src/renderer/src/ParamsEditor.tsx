import type { ReactNode } from 'react'
import { newId } from '../../shared/checkTree'
import type { ActionParam } from '../../shared/types'
import { Hint, usePlaceholder } from './verbose'

export default function ParamsEditor(props: {
  params: ActionParam[]
  onChange(params: ActionParam[]): void
  /** Explanation shown in verbose mode. */
  hint: ReactNode
  labelHeader: string
  /** e.g. "Use in steps as". */
  usage: string
  token(name: string): string
}): React.JSX.Element {
  const { params, onChange, hint, labelHeader, usage, token } = props
  const ph = usePlaceholder()
  const set = (id: string, patch: Partial<ActionParam>): void => onChange(params.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  const add = (): void => onChange([...params, { id: newId(), name: '', label: '' }])
  const named = params.filter((p) => p.name.trim())

  return (
    <>
      <h4 className="dialog-section">Parameters</h4>
      <Hint>{hint}</Hint>
      {params.length > 0 && (
        <table className="table params-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>{labelHeader}</th>
              <th>Default value</th>
              <th>Required</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {params.map((p) => (
              <tr key={p.id}>
                <td>
                  <input
                    className="mono"
                    placeholder={ph('file', 'name')}
                    value={p.name}
                    onChange={(e) => set(p.id, { name: e.target.value.replace(/[{}\s]/g, '') })}
                  />
                </td>
                <td>
                  <input placeholder={ph('e.g. Model file name', p.name || 'label')} value={p.label} onChange={(e) => set(p.id, { label: e.target.value })} />
                </td>
                <td>
                  <input
                    className="mono"
                    placeholder={ph('e.g. model.onnx')}
                    value={p.default ?? ''}
                    onChange={(e) => set(p.id, { default: e.target.value || undefined })}
                  />
                </td>
                <td className="center">
                  <input
                    type="checkbox"
                    checked={!!p.required}
                    onChange={(e) => set(p.id, { required: e.target.checked || undefined })}
                  />
                </td>
                <td>
                  <button className="danger" onClick={() => onChange(params.filter((x) => x.id !== p.id))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row wrap">
        <button onClick={add}>+ Add parameter</button>
        {named.length > 0 && (
          <span className="muted small">
            {usage}{' '}
            {named.map((p) => (
              <code key={p.id} className="param-token">
                {token(p.name.trim())}
              </code>
            ))}
          </span>
        )}
      </div>
    </>
  )
}
