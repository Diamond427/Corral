import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { api } from './api'

export interface TerminalHandle {
  /** Types a command into the shell and presses Enter. Returns false if no session is open. */
  run(command: string): boolean
}

interface Props {
  deviceId: string
  online: boolean
  active: boolean
  ref?: Ref<TerminalHandle>
}

type SessionState = { kind: 'opening' } | { kind: 'open' } | { kind: 'closed'; reason: string }

export default function Terminal({ deviceId, online, active, ref }: Props): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const sessionRef = useRef<string | null>(null)
  const [session, setSession] = useState<SessionState>({ kind: 'opening' })
  const [attempt, setAttempt] = useState(0)

  useImperativeHandle(ref, () => ({
    run(command) {
      const sid = sessionRef.current
      if (!sid) return false
      api.writeShell(sid, command + '\r')
      termRef.current?.focus()
      return true
    }
  }))

  useEffect(() => {
    const term = new XTerm({
      fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 10000,
      lineHeight: 1.15,
      theme: {
        background: '#0a0c0f',
        foreground: '#d8dce2',
        cursor: '#76b900',
        cursorAccent: '#0a0c0f',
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
    term.loadAddon(fit)
    term.open(containerRef.current!)
    fit.fit()
    termRef.current = term
    fitRef.current = fit

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true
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
    const copyOnRightClick = (e: MouseEvent): void => {
      e.preventDefault()
      const text = term.getSelection()
      if (!text) return
      void navigator.clipboard.writeText(text)
      term.clearSelection()
    }
    containerRef.current!.addEventListener('contextmenu', copyOnRightClick, true)

    const offData = api.onShellData((sid, data) => sid === sessionRef.current && term.write(data))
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
      container.removeEventListener('contextmenu', copyOnRightClick, true)
      observer.disconnect()
      offData()
      offExit()
      input.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [])

  useEffect(() => {
    if (active) termRef.current?.focus()
  }, [active])

  useEffect(() => {
    if (!online) return
    const term = termRef.current!
    let cancelled = false
    setSession({ kind: 'opening' })
    fitRef.current?.fit()
    api
      .openShell(deviceId, term.cols, term.rows)
      .then((sid) => {
        if (cancelled) return api.closeShell(sid)
        sessionRef.current = sid
        setSession({ kind: 'open' })
        term.focus()
      })
      .catch((err: Error) => {
        if (cancelled) return
        term.write(`\r\n\x1b[31m[Could not open shell: ${err.message}]\x1b[0m\r\n`)
        setSession({ kind: 'closed', reason: 'Open failed' })
      })
    return () => {
      cancelled = true
      if (sessionRef.current) {
        api.closeShell(sessionRef.current)
        sessionRef.current = null
      }
    }
  }, [deviceId, online, attempt])

  return (
    <div className="terminal-wrap">
      <div className="terminal" ref={containerRef} />
      {!online && <div className="terminal-overlay">Device not connected — the terminal reopens when it is back</div>}
      {online && session.kind === 'closed' && (
        <div className="terminal-overlay">
          <span>{session.reason}</span>
          <button className="primary" onClick={() => setAttempt((a) => a + 1)}>
            Open new session
          </button>
        </div>
      )}
    </div>
  )
}
