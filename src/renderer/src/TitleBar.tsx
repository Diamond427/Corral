import type { ConnState } from '../../shared/types'
import { AppIcon, CloseIcon } from './icons'

export interface TitleTab {
  id: string
  name: string
  program?: string
  host: string
  state: ConnState
}

interface Props {
  /** Omitted while locked: only the app name is shown. */
  tabs?: TitleTab[]
  activeTab?: string | null
  online?: number
  offline?: number
  onHome?: () => void
  onSelect?: (id: string) => void
  onClose?: (id: string) => void
}

/** Replaces the Windows title bar: home tab, device tabs, a drag area, and room for the native window buttons. */
export default function TitleBar({ tabs, activeTab = null, online, offline, onHome, onSelect, onClose }: Props): React.JSX.Element {
  const locked = tabs === undefined
  return (
    <header className="titlebar">
      <div className="titlebar-tabs" role="tablist" onWheel={(e) => e.deltaY && (e.currentTarget.scrollLeft += e.deltaY)}>
        <div
          role="tab"
          aria-selected={!locked && activeTab === null}
          className={`home-tab ${!locked && activeTab === null ? 'active' : ''} ${locked ? 'locked' : ''}`}
          title={locked ? undefined : 'Dashboard, programs, checks, actions and settings'}
          onClick={onHome}
        >
          <AppIcon size={18} />
          <span className="home-tab-label">Jetson Manager</span>
        </div>
        {tabs?.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === activeTab}
            className={`device-tab ${t.id === activeTab ? 'active' : ''}`}
            title={`${t.name} · ${t.program ?? 'No program'} · ${t.host}`}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onMouseUp={(e) => e.button === 1 && onClose?.(t.id)}
            onClick={() => onSelect?.(t.id)}
          >
            <span className={`dot ${t.state}`} />
            <span className="device-tab-name">{t.name}</span>
            {t.program && <span className="device-tab-program">{t.program}</span>}
            <button
              className="device-tab-close"
              title="Close tab"
              aria-label={`Close ${t.name}`}
              onClick={(e) => {
                e.stopPropagation()
                onClose?.(t.id)
              }}
            >
              <CloseIcon />
            </button>
          </div>
        ))}
      </div>
      <div className="titlebar-drag" />
      {online !== undefined && offline !== undefined && (
        <div className="summary" title={`${online} online, ${offline} not online`}>
          <span className="dot online" /> {online}
          <span className="summary-label">online</span>
          <span className="sep" />
          <span className="dot offline" /> {offline}
          <span className="summary-label">not online</span>
        </div>
      )}
    </header>
  )
}
