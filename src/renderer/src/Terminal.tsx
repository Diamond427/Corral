import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { api } from './api'
import Modal from './Modal'
import {
  HIGHLIGHT_COLORS,
  loadTermFontSize,
  loadTermHighlights,
  saveTermFontSize,
  saveTermHighlights,
  StreamHighlighter,
  TERM_FONT_DEFAULT,
  TERM_FONT_MAX,
  TERM_FONT_MIN,
  type TermHighlight
} from './termHighlight'

export interface TerminalHandle {
  /** Types a command into the shell and presses Enter. Returns false if no session is open. */
  run(command: string): boolean
  /** Snapshot for moving the tab: live session id + buffer text. Parks the shell so unmount won't close it. */
  park(): { shellSessionId?: string; terminalBuffer: string }
}

interface Props {
  deviceId: string
  online: boolean
  active: boolean
  /** Fired when the shell reports its working directory (OSC 7). */
  onCwd?: (path: string) => void
  /** Restore a parked shell/buffer after the tab was dragged here. */
  restore?: { shellSessionId?: string; terminalBuffer?: string } | null
  ref?: Ref<TerminalHandle>
}

type SessionState = { kind: 'opening' } | { kind: 'open' } | { kind: 'closed'; reason: string }
type Menu = { x: number; y: number }

/**
 * Bash setup written once after the shell opens: emit OSC 7 for the current directory on every prompt,
 * then clear the screen and scrollback so the injection isn't left visible. Ubuntu devices use bash.
 */
const OSC7_SETUP =
  '__jm_cwd(){ printf "\\033]7;file://%s%s\\033\\\\" "${HOSTNAME:-}" "$PWD"; };' +
  'PROMPT_COMMAND="__jm_cwd${PROMPT_COMMAND:+; $PROMPT_COMMAND}";' +
  '__jm_cwd; clear; printf "\\033[3J"'

const SEARCH_DECORATIONS: NonNullable<ISearchOptions['decorations']> = {
  matchBackground: '#5a4a1a',
  matchBorder: '#e3b341',
  matchOverviewRuler: '#e3b341',
  activeMatchBackground: '#76b900',
  activeMatchBorder: '#a6eb32',
  activeMatchColorOverviewRuler: '#76b900'
}

/** `file://host/path` or `file:///path` → absolute path. */
function cwdFromOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

function bufferText(term: XTerm): string {
  const buf = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
  return lines.join('\n').replace(/\s+$/, '')
}

function newId(): string {
  return `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export default function Terminal({ deviceId, online, active, onCwd, restore, ref }: Props): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const sessionRef = useRef<string | null>(null)
  const restoreRef = useRef(restore)
  restoreRef.current = restore
  const onCwdRef = useRef(onCwd)
  onCwdRef.current = onCwd
  const highlighter = useRef(new StreamHighlighter())
  const findInputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const [session, setSession] = useState<SessionState>({ kind: 'opening' })
  const [attempt, setAttempt] = useState(0)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findStats, setFindStats] = useState<{ index: number; count: number } | null>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const [fontSize, setFontSize] = useState(loadTermFontSize)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [highlightDraft, setHighlightDraft] = useState<TermHighlight[]>(() => loadTermHighlights())
  const [fontDraft, setFontDraft] = useState(loadTermFontSize)

  useImperativeHandle(ref, () => ({
    run(command) {
      const sid = sessionRef.current
      if (!sid) return false
      api.writeShell(sid, command + '\r')
      termRef.current?.focus()
      return true
    },
    park() {
      const term = termRef.current
      // Prefer the rendered rows (same source the UI shows). The buffer API can lag or
      // disagree with the DOM right after writes, which used to park an empty prompt only.
      const fromBuf = term ? bufferText(term) : ''
      const rows = term?.element?.querySelector('.xterm-rows')
      const fromDom = (rows?.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s+$/, '')
      const buffer = fromDom.length >= fromBuf.length ? fromDom : fromBuf
      const sid = sessionRef.current
      return { shellSessionId: sid ?? undefined, terminalBuffer: buffer }
    }
  }))

  useEffect(() => {
    highlighter.current.setRules(loadTermHighlights())
    const term = new XTerm({
      // Needed for SearchAddon match decorations (highlight all).
      allowProposedApi: true,
      fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: loadTermFontSize(),
      cursorBlink: true,
      scrollback: 10000,
      lineHeight: 1.15,
      // Keep a ruler slot for find marks but hide the border line (width 0 = no strip).
      overviewRuler: { width: 0 },
      theme: {
        background: '#0a0c0f',
        foreground: '#d8dce2',
        cursor: '#76b900',
        cursorAccent: '#0a0c0f',
        overviewRulerBorder: '#0a0c0f',
        selectionBackground: '#2b3a52',
        black: '#1c2027',
        red: '#f2736b',
        green: '#8fcf3c',
        yellow: '#e3b341',
        blue: '#6cb6ff',
        magenta: '#d2a8ff',
        cyan: '#56d4dd',
        white: '#c9d1d9',
        brightBlack: '#5c6370',
        brightRed: '#ff938a',
        brightGreen: '#a6e07a',
        brightYellow: '#f2cc60',
        brightBlue: '#91cbff',
        brightMagenta: '#e2c5ff',
        brightCyan: '#7ee2ea',
        brightWhite: '#f0f3f6'
      }
    })
    const fit = new FitAddon()
    const search = new SearchAddon({ highlightLimit: 2000 })
    term.loadAddon(fit)
    term.loadAddon(search)
    term.open(containerRef.current!)
    fit.fit()
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search

    term.parser.registerOscHandler(7, (data) => {
      const cwd = cwdFromOsc7(data)
      if (cwd) onCwdRef.current?.(cwd)
      return true
    })

    const selection = term.onSelectionChange(() => setHasSelection(term.hasSelection()))
    const results = search.onDidChangeResults((e) => setFindStats({ index: e.resultIndex, count: e.resultCount }))
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyF') {
        setFindOpen(true)
        return false
      }
      if (!e.ctrlKey || !e.shiftKey) return true
      if (e.code === 'KeyC') {
        const text = term.getSelection()
        if (text) void navigator.clipboard.writeText(text)
        return false
      }
      if (e.code === 'KeyV') {
        void navigator.clipboard.readText().then((text) => sessionRef.current && api.writeShell(sessionRef.current, text))
        return false
      }
      return true
    })
    const input = term.onData((d) => sessionRef.current && api.writeShell(sessionRef.current, d))
    const onContextMenu = (e: MouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.shiftKey) {
        setHasSelection(term.hasSelection())
        setMenu({ x: e.clientX, y: e.clientY })
        return
      }
      const text = term.getSelection()
      if (!text) return
      void navigator.clipboard.writeText(text)
      term.clearSelection()
    }
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const delta = e.deltaY < 0 ? 1 : -1
      setFontSize((prev) => {
        const next = Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, prev + delta))
        if (next === prev) return prev
        saveTermFontSize(next)
        term.options.fontSize = next
        fit.fit()
        if (sessionRef.current) api.resizeShell(sessionRef.current, term.cols, term.rows)
        return next
      })
    }
    containerRef.current!.addEventListener('contextmenu', onContextMenu, true)
    containerRef.current!.addEventListener('wheel', onWheel, { passive: false })

    const offData = api.onShellData((sid, data) => {
      if (sid !== sessionRef.current) return
      term.write(highlighter.current.push(data))
    })
    const offExit = api.onShellExit((sid, reason) => {
      if (sid !== sessionRef.current) return
      sessionRef.current = null
      term.write(`\r\n\x1b[33m[${reason}]\x1b[0m\r\n`)
      setSession({ kind: 'closed', reason })
    })

    const observer = new ResizeObserver(() => {
      // A hidden tab has zero size; fitting it would shrink the remote shell to a couple of columns.
      if (!containerRef.current?.offsetWidth) return
      fit.fit()
      if (sessionRef.current) api.resizeShell(sessionRef.current, term.cols, term.rows)
    })
    observer.observe(containerRef.current!)

    const container = containerRef.current!
    return () => {
      container.removeEventListener('contextmenu', onContextMenu, true)
      container.removeEventListener('wheel', onWheel)
      observer.disconnect()
      offData()
      offExit()
      selection.dispose()
      results.dispose()
      input.dispose()
      term.dispose()
      termRef.current = null
      searchRef.current = null
    }
  }, [])

  useEffect(() => {
    if (active) termRef.current?.focus()
  }, [active])

  useEffect(() => {
    if (!findOpen) {
      searchRef.current?.clearDecorations()
      setFindStats(null)
      return
    }
    findInputRef.current?.focus()
    findInputRef.current?.select()
  }, [findOpen])

  useEffect(() => {
    const search = searchRef.current
    if (!findOpen || !search) return
    if (!findQuery) {
      search.clearDecorations()
      setFindStats({ index: -1, count: 0 })
      return
    }
    search.findNext(findQuery, { decorations: SEARCH_DECORATIONS, incremental: true })
  }, [findQuery, findOpen])

  useEffect(() => {
    if (!menu) return
    const close = (e: Event): void => {
      if (!(e.target instanceof Node && menuRef.current?.contains(e.target))) setMenu(null)
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  useEffect(() => {
    if (!online) return
    const term = termRef.current!
    let cancelled = false
    /** Session taken over from another window — Strict Mode remount must re-park, not kill. */
    let adoptedSid: string | null = null
    /** Epoch returned by adopt; park must pass it so a late cleanup cannot noop the remount's sink. */
    let adoptedEpoch = 0
    /** Shell id while OSC7 setup runs (before sessionRef is published). */
    let openingSid: string | null = null
    setSession({ kind: 'opening' })
    fitRef.current?.fit()
    const parked = restoreRef.current
    const start = async (): Promise<void> => {
      if (parked?.shellSessionId) {
        // Retry adopt: Strict Mode / slow window load can race the park handoff.
        let epoch = 0
        for (let i = 0; i < 8 && !cancelled; i++) {
          epoch = await api.adoptShell(parked.shellSessionId, term.cols, term.rows)
          if (epoch) break
          const still = await api.hasShell(parked.shellSessionId)
          if (!still) break
          await new Promise((r) => setTimeout(r, 50 * (i + 1)))
        }
        if (cancelled) {
          if (epoch) void api.parkShell(parked.shellSessionId, epoch)
          return
        }
        if (epoch) {
          if (parked.terminalBuffer) {
            term.reset()
            term.write(parked.terminalBuffer.replace(/\n/g, '\r\n') + '\r\n')
          }
          adoptedSid = parked.shellSessionId
          adoptedEpoch = epoch
          sessionRef.current = parked.shellSessionId
          setSession({ kind: 'open' })
          term.focus()
          return
        }
      }
      const sid = await api.openShell(deviceId, term.cols, term.rows)
      if (cancelled) {
        void api.closeShell(sid)
        return
      }
      openingSid = sid
      // Inject cwd tracking after the login banner, then clear so the injection isn't visible.
      // sessionRef stays unset until that finishes — otherwise a fast first command (or tab park)
      // can land before `clear` and get wiped from the buffer.
      await new Promise((r) => setTimeout(r, 400))
      if (cancelled) {
        void api.closeShell(sid)
        return
      }
      api.writeShell(sid, OSC7_SETUP + '\r')
      await new Promise((r) => setTimeout(r, 350))
      if (cancelled) {
        void api.closeShell(sid)
        return
      }
      sessionRef.current = sid
      openingSid = null
      setSession({ kind: 'open' })
      term.focus()
    }
    void start().catch((err: Error) => {
      if (cancelled) return
      term.write(`\r\n\x1b[31m[Could not open shell: ${err.message}]\x1b[0m\r\n`)
      setSession({ kind: 'closed', reason: 'Open failed' })
    })
    return () => {
      cancelled = true
      const sid = sessionRef.current ?? openingSid
      sessionRef.current = null
      openingSid = null
      if (!sid) return
      if (adoptedSid === sid) {
        // Park for Strict Mode remount. Epoch guards against a late park after remount adopt.
        void api.parkShell(sid, adoptedEpoch)
        return
      }
      void api.closeShell(sid)
    }
  }, [deviceId, online, attempt])

  const copySelected = (): void => {
    const text = termRef.current?.getSelection()
    if (text) void navigator.clipboard.writeText(text)
  }

  const copyAll = (): void => {
    const term = termRef.current
    if (!term) return
    void navigator.clipboard.writeText(bufferText(term))
  }

  const paste = (): void => {
    void navigator.clipboard.readText().then((text) => {
      if (sessionRef.current) api.writeShell(sessionRef.current, text)
      termRef.current?.focus()
    })
  }

  const findNext = (back = false): void => {
    const q = findQuery
    if (!q) return
    const opts: ISearchOptions = { decorations: SEARCH_DECORATIONS }
    if (back) searchRef.current?.findPrevious(q, opts)
    else searchRef.current?.findNext(q, opts)
  }

  const applyFont = (size: number): void => {
    const next = Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, Math.round(size)))
    saveTermFontSize(next)
    setFontSize(next)
    const term = termRef.current
    if (!term) return
    term.options.fontSize = next
    fitRef.current?.fit()
    if (sessionRef.current) api.resizeShell(sessionRef.current, term.cols, term.rows)
  }

  const openSettings = (): void => {
    setHighlightDraft(loadTermHighlights().map((r) => ({ ...r })))
    setFontDraft(loadTermFontSize())
    setSettingsOpen(true)
  }

  const saveSettings = (): void => {
    const cleaned = highlightDraft
      .map((r) => ({ ...r, word: r.word.trim() }))
      .filter((r) => r.word)
    saveTermHighlights(cleaned)
    highlighter.current.setRules(cleaned)
    applyFont(fontDraft)
    setSettingsOpen(false)
    termRef.current?.focus()
  }

  const findLabel =
    findStats == null
      ? ''
      : !findQuery
        ? ''
        : findStats.count === 0
          ? 'No matches'
          : findStats.index < 0
            ? `${findStats.count} matches`
            : `${findStats.index + 1} of ${findStats.count}`

  return (
    <div className="terminal-wrap">
      {findOpen && (
        <div className="term-find">
          <input
            ref={findInputRef}
            className="mono"
            value={findQuery}
            placeholder="Find in terminal"
            spellCheck={false}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                findNext(e.shiftKey)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setFindOpen(false)
                termRef.current?.focus()
              }
            }}
          />
          <span className={`term-find-count ${findQuery && findStats?.count === 0 ? 'miss' : ''}`}>{findLabel}</span>
          <button type="button" title="Previous" onClick={() => findNext(true)}>
            ↑
          </button>
          <button type="button" title="Next" onClick={() => findNext(false)}>
            ↓
          </button>
          <button
            type="button"
            title="Close"
            onClick={() => {
              setFindOpen(false)
              termRef.current?.focus()
            }}
          >
            ×
          </button>
        </div>
      )}
      <div className="terminal" ref={containerRef} title={`Font ${fontSize}px · Ctrl+scroll to zoom`} />
      {!online && <div className="terminal-overlay">Device not connected — the terminal reopens when it is back</div>}
      {online && session.kind === 'closed' && (
        <div className="terminal-overlay">
          <span>{session.reason}</span>
          <button className="primary" onClick={() => setAttempt((a) => a + 1)}>
            Open new session
          </button>
        </div>
      )}
      {menu && (
        <div
          ref={menuRef}
          className="context-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 220) }}
          onClick={() => setMenu(null)}
        >
          <button disabled={!hasSelection} onClick={copySelected}>
            Copy selected
          </button>
          <button onClick={copyAll}>Copy all</button>
          <button onClick={() => setFindOpen(true)}>Find text…</button>
          <button disabled={session.kind !== 'open'} onClick={paste}>
            Paste
          </button>
          <button onClick={() => termRef.current?.clear()}>Clear screen</button>
          <button onClick={openSettings}>Terminal settings…</button>
        </div>
      )}
      {settingsOpen && (
        <Modal
          title="Terminal settings"
          className="compact term-settings"
          onClose={() => setSettingsOpen(false)}
          foot={
            <>
              <button type="button" onClick={() => setSettingsOpen(false)}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={saveSettings}>
                Save
              </button>
            </>
          }
        >
          <label>Font size</label>
          <div className="row">
            <input
              className="narrow"
              type="number"
              min={TERM_FONT_MIN}
              max={TERM_FONT_MAX}
              value={fontDraft}
              onChange={(e) => setFontDraft(Number(e.target.value) || TERM_FONT_DEFAULT)}
            />
            <span className="muted small">px · Ctrl+scroll in the terminal also zooms</span>
          </div>
          <label>Highlight words</label>
          <p className="muted small" style={{ marginTop: 0 }}>
            New output matching these words is colored (e.g. <code>success</code> in green). Applies to whole words in
            each chunk of output — typing is not delayed. Already-shown text is not recolored.
          </p>
          <div className="term-highlight-list">
            {highlightDraft.map((row, i) => (
              <div className="term-highlight-row" key={row.id}>
                <input
                  className="mono"
                  placeholder="word"
                  value={row.word}
                  spellCheck={false}
                  onChange={(e) =>
                    setHighlightDraft((rows) => rows.map((r, j) => (j === i ? { ...r, word: e.target.value } : r)))
                  }
                />
                <select
                  value={row.color}
                  onChange={(e) =>
                    setHighlightDraft((rows) => rows.map((r, j) => (j === i ? { ...r, color: e.target.value } : r)))
                  }
                  style={{ color: row.color }}
                >
                  {HIGHLIGHT_COLORS.map((c) => (
                    <option key={c.color} value={c.color} style={{ color: c.color }}>
                      {c.label}
                    </option>
                  ))}
                  {!HIGHLIGHT_COLORS.some((c) => c.color === row.color) && (
                    <option value={row.color}>Custom</option>
                  )}
                </select>
                <span className="term-swatch" style={{ background: row.color }} title={row.color} />
                <button
                  type="button"
                  className="danger"
                  title="Remove"
                  onClick={() => setHighlightDraft((rows) => rows.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setHighlightDraft((rows) => [...rows, { id: newId(), word: '', color: HIGHLIGHT_COLORS[0].color }])
            }
          >
            Add word
          </button>
        </Modal>
      )}
    </div>
  )
}
