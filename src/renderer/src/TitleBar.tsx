import { useEffect, useRef, useState } from 'react'
import type { ConnState } from '../../shared/types'
import { api } from './api'
import { AppIcon, CloseIcon, FileIcon } from './icons'

export interface TitleTab {
  id: string
  name: string
  program?: string
  host: string
  state: ConnState
  /** File tabs are popped-out viewers; they don't drag between windows. */
  kind?: 'device' | 'file'
}

type DropHint = 'stay' | 'merge' | 'detach'

interface Props {
  /** Omitted while locked: only the app name is shown. */
  tabs?: TitleTab[]
  /** False for a window opened by dragging a tab out: no home tab. */
  home?: boolean
  activeTab?: string | null
  online?: number
  offline?: number
  onHome?: () => void
  onSelect?: (id: string) => void
  onClose?: (id: string) => void
  /** Remove the tab after it was moved to another window or detached into a new one. */
  onDetach?: (id: string) => void
}

const DRAG_PX = 8

const HINT: Record<DropHint, string> = {
  stay: 'Release to cancel',
  merge: 'Release to merge into this window',
  detach: 'Release to open in a new window'
}

/** Replaces the Windows title bar: home tab, device tabs, a drag area, and room for the native window buttons. */
export default function TitleBar({
  tabs,
  home = true,
  activeTab = null,
  online,
  offline,
  onHome,
  onSelect,
  onClose,
  onDetach
}: Props): React.JSX.Element {
  const locked = tabs === undefined
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [hint, setHint] = useState<DropHint>('stay')
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null)
  const [mergeTarget, setMergeTarget] = useState(false)
  const drag = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const previewAt = useRef(0)

  useEffect(() => api.onTabHighlight(setMergeTarget), [])

  const clearDrag = (): void => {
    setDraggingId(null)
    setGhost(null)
    setHint('stay')
    drag.current = null
    void api.endDeviceTabDrag()
  }

  const endDrag = async (id: string, moved: boolean): Promise<void> => {
    setDraggingId(null)
    setGhost(null)
    setHint('stay')
    drag.current = null
    if (!moved) {
      void api.endDeviceTabDrag()
      onSelect?.(id)
      return
    }
    try {
      const result = await api.dropDeviceTab(id)
      if (result === 'moved' || result === 'detached') onDetach?.(id)
      else void api.endDeviceTabDrag()
    } catch (err) {
      void api.endDeviceTabDrag()
      console.error(err)
    }
  }

  const dragging = tabs?.find((t) => t.id === draggingId)

  return (
    <header className={`titlebar ${mergeTarget ? 'tab-merge-target' : ''}`}>
      <div className="titlebar-tabs" role="tablist">
        {(home || locked) && (
          <div
            role="tab"
            aria-selected={!locked && activeTab === null}
            className={`home-tab ${!locked && activeTab === null ? 'active' : ''} ${locked ? 'locked' : ''}`}
            title={locked ? undefined : 'Dashboard, programs, checks, actions and settings'}
            onClick={onHome}
          >
            <AppIcon size={18} />
            <span className="home-tab-label">Corral</span>
          </div>
        )}
        {tabs?.map((t) => {
          const file = t.kind === 'file'
          return (
            <div
              key={t.id}
              role="tab"
              aria-selected={t.id === activeTab}
              className={`device-tab ${file ? 'file-tab' : ''} ${t.id === activeTab ? 'active' : ''} ${draggingId === t.id ? 'dragging' : ''}`}
              title={
                file
                  ? `${t.name}\n${t.host}${t.program ? `\n${t.program}` : ''}`
                  : `${t.name} · ${t.program ?? 'No program'} · ${t.host}\nDrag out to a new window, or onto another Corral window`
              }
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onMouseUp={(e) => e.button === 1 && onClose?.(t.id)}
              onClick={file ? () => onSelect?.(t.id) : undefined}
              onPointerDown={
                file
                  ? undefined
                  : (e) => {
                      if (e.button !== 0) return
                      e.currentTarget.setPointerCapture(e.pointerId)
                      drag.current = { id: t.id, x: e.clientX, y: e.clientY, moved: false }
                    }
              }
              onPointerMove={
                file
                  ? undefined
                  : (e) => {
                      const d = drag.current
                      if (!d || d.id !== t.id) return
                      if (!d.moved && (Math.abs(e.clientX - d.x) > DRAG_PX || Math.abs(e.clientY - d.y) > DRAG_PX)) {
                        d.moved = true
                        setDraggingId(t.id)
                      }
                      if (d.moved) {
                        setGhost({ x: e.clientX, y: e.clientY })
                        const now = Date.now()
                        if (now - previewAt.current > 40) {
                          previewAt.current = now
                          void api.previewDeviceTabDrop().then(setHint)
                        }
                      }
                    }
              }
              onPointerUp={
                file
                  ? undefined
                  : (e) => {
                      if (e.button !== 0) return
                      const d = drag.current
                      if (!d || d.id !== t.id) return
                      void endDrag(t.id, d.moved)
                    }
              }
              onPointerCancel={file ? undefined : clearDrag}
              onLostPointerCapture={
                file
                  ? undefined
                  : () => {
                      if (drag.current?.id === t.id) clearDrag()
                    }
              }
            >
              {file ? <FileIcon size={14} /> : <span className={`dot ${t.state}`} />}
              <span className="device-tab-name">{t.name}</span>
              {t.program && <span className="device-tab-program">{t.program}</span>}
              <button
                className="device-tab-close"
                title="Close tab"
                aria-label={`Close ${t.name}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onClose?.(t.id)
                }}
              >
                <CloseIcon />
              </button>
            </div>
          )
        })}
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
      {dragging && ghost && (
        <div
          className={`tab-drag-ghost ${hint}`}
          style={{ left: ghost.x + 14, top: ghost.y + 14 }}
          aria-hidden
        >
          <div className="tab-drag-ghost-tab">
            <span className={`dot ${dragging.state}`} />
            <span className="tab-drag-ghost-name">{dragging.name}</span>
            {dragging.program && <span className="muted small">{dragging.program}</span>}
          </div>
          <div className="tab-drag-ghost-hint">{HINT[hint]}</div>
        </div>
      )}
    </header>
  )
}
