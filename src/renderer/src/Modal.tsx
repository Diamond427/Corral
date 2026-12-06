import { useEffect, useRef, useState, type ReactNode } from 'react'

interface Props {
  title: string
  className?: string
  onClose(): void
  /** Shown at the right of the title. */
  head?: ReactNode
  foot: ReactNode
  children: ReactNode
  /** 0–1: a thin progress line along the top edge; null/undefined: none. */
  progress?: number | null
  /** Ctrl+S: save without closing. */
  onSave?(): void
}

const FULL_KEY = 'jm.dialogFullScreen'

/** The last visible dialog gets the keys (dialogs in hidden device tabs don't count). */
export function isTopmost(el: Element | null): boolean {
  const open = [...document.querySelectorAll('.modal-backdrop')].filter((m) => m.getClientRects().length > 0)
  return !!el && open[open.length - 1] === el
}

/** Closes on Escape and on a click outside. React stops mousedown inside it, so outside-click handlers within must listen in the capture phase. */
export default function Modal({ title, className, onClose, head, foot, children, progress, onSave }: Props): React.JSX.Element {
  const compact = /\bcompact\b/.test(className ?? '')
  const [full, setFull] = useState(() => !compact && localStorage.getItem(FULL_KEY) === '1')

  const backdrop = useRef<HTMLDivElement>(null)

  const saveRef = useRef(onSave)
  saveRef.current = onSave

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const saveKey = (e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyS' || e.key.toLowerCase() === 's')
      if (e.key !== 'Escape' && !saveKey) return
      if (!isTopmost(backdrop.current)) return
      if (saveKey) {
        e.preventDefault()
        if (!e.repeat) saveRef.current?.()
        return
      }
      // Escape in a code editor closes its own popups.
      if ((e.target as Element | null)?.closest?.('.monaco-editor')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const toggle = (): void => {
    const next = !full
    setFull(next)
    localStorage.setItem(FULL_KEY, next ? '1' : '0')
  }

  return (
    <div ref={backdrop} className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ${className ?? ''} ${full ? 'full' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        {progress != null && (
          <div className="modal-progress" role="progressbar" aria-valuenow={Math.round(progress * 100)}>
            <div style={{ width: `${Math.max(0, Math.min(1, progress)) * 100}%` }} />
          </div>
        )}
        <div
          className="modal-head"
          onDoubleClick={(e) => {
            if (!compact && !(e.target as Element).closest('button, input, select')) toggle()
          }}
        >
          <h3>{title}</h3>
          <div className="modal-head-tools">
            {head}
            {!compact && (
              <button
                className="icon-button"
                title={full ? 'Exit full screen (or double-click the title bar)' : 'Full screen (or double-click the title bar)'}
                aria-label={full ? 'Exit full screen' : 'Full screen'}
                onClick={toggle}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6">
                  {full ? (
                    <path d="M6 1.5V6H1.5M10 1.5V6h4.5M6 14.5V10H1.5M10 14.5V10h4.5" />
                  ) : (
                    <path d="M1.5 6V1.5H6M14.5 6V1.5H10M1.5 10v4.5H6M14.5 10v4.5H10" />
                  )}
                </svg>
              </button>
            )}
          </div>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{foot}</div>
      </div>
    </div>
  )
}
