import { useEffect, useRef, useState } from 'react'
import { paramLabel } from '../../shared/actionTree'
import type { Action, ActionParam } from '../../shared/types'
import Modal from './Modal'
import { Hint } from './verbose'

/** Values entered last time for each action, so running it on the next device starts with them. */
const lastValues = new Map<string, Record<string, string>>()

export default function RunParamsDialog(props: {
  action: Action
  params: ActionParam[]
  deviceName: string
  /** Replaces "Run <action> on <device>". */
  title?: string
  /** Replaces "Run". */
  okLabel?: string
  onRun(values: Record<string, string>): void
  onClose(): void
}): React.JSX.Element {
  const { action, params, deviceName, title, okLabel, onRun, onClose } = props
  const [values, setValues] = useState<Record<string, string>>(() => {
    const last = lastValues.get(action.id) ?? {}
    return Object.fromEntries(params.map((p) => [p.name, last[p.name] ?? p.default ?? '']))
  })
  const [error, setError] = useState('')
  const first = useRef<HTMLInputElement>(null)

  useEffect(() => {
    first.current?.focus()
    first.current?.select()
  }, [])

  const run = (): void => {
    const missing = params.find((p) => p.required && !values[p.name]?.trim())
    if (missing) return setError(`Enter ${paramLabel(missing)}.`)
    lastValues.set(action.id, values)
    onRun(values)
  }

  return (
    <Modal
      className="compact run-params-dialog"
      title={title ?? `Run ${action.name} on ${deviceName}`}
      onClose={onClose}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          <div className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={run}>
            {okLabel ?? 'Run'}
          </button>
        </>
      }
    >
      <form
        className="form-grid wide"
        onSubmit={(e) => {
          e.preventDefault()
          run()
        }}
      >
        {params.map((p, i) => (
          <label key={p.name} className="contents">
            <span title={`{${p.name}}`}>
              {paramLabel(p)}
              {p.required && <span className="required"> *</span>}
            </span>
            <input
              ref={i === 0 ? first : undefined}
              className="mono"
              placeholder={p.default}
              value={values[p.name] ?? ''}
              onChange={(e) => {
                setValues((v) => ({ ...v, [p.name]: e.target.value }))
                setError('')
              }}
            />
          </label>
        ))}
        <button type="submit" hidden />
      </form>
      <Hint>
        <p className="muted small">
          Each value replaces its <code>{'{name}'}</code> in the action's commands and paths. Values from the last run of
          this action are filled in.
        </p>
      </Hint>
    </Modal>
  )
}
