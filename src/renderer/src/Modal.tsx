import { useEffect, type ReactNode } from 'react'

interface Props {
  title: string
  className?: string
  onClose(): void
  foot: ReactNode
  children: ReactNode
}

/** Closes on Escape and on a click outside. React stops mousedown inside it, so outside-click handlers within must listen in the capture phase. */
export default function Modal({ title, className, onClose, foot, children }: Props): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ${className ?? ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{foot}</div>
      </div>
    </div>
  )
}
