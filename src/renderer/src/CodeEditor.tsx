import { useEffect, useRef, useState } from 'react'

type Monaco = typeof import('./monaco')
let loading: Promise<Monaco> | undefined
const loadMonaco = (): Promise<Monaco> => (loading ??= import('./monaco'))

/** A VS Code editor (Monaco). Shows a plain text box until it has loaded. */
export default function CodeEditor(props: {
  value: string
  onChange(value: string): void
  /** A Monaco language id ('shell', 'javascript', 'json', 'plaintext', …). */
  language: string
  readOnly?: boolean
  placeholder?: string
  /** Starting height in px; the user can drag the bottom edge. 'fill' takes the free height of a flex column. */
  height?: number | 'fill'
  /** JavaScript only: parameter names to offer in completion. */
  params?: string[]
  className?: string
}): React.JSX.Element {
  const { value, onChange, language, readOnly = false, placeholder, height = 160, params } = props
  const fill = height === 'fill'
  const className = `${fill ? 'fill' : ''} ${props.className ?? ''}`
  const style = fill ? undefined : { height }
  const box = useRef<HTMLDivElement>(null)
  const editor = useRef<import('monaco-editor').editor.IStandaloneCodeEditor | null>(null)
  const emitted = useRef(new Set<string>())
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    loadMonaco()
      .then(({ monaco }) => {
        if (disposed || !box.current) return
        const ed = monaco.editor.create(box.current, {
          value,
          language,
          theme: 'jm-dark',
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 13,
          fontFamily: '"Cascadia Mono", Consolas, monospace',
          tabSize: 2,
          scrollBeyondLastLine: false,
          renderLineHighlight: 'line',
          lineNumbersMinChars: 3,
          wordWrap: 'off',
          placeholder,
          readOnly,
          fixedOverflowWidgets: true,
          scrollbar: { alwaysConsumeMouseWheel: false }
        })
        // Scripts run on Linux: an empty editor on Windows would otherwise use \r\n.
        ed.getModel()?.setEOL(monaco.editor.EndOfLineSequence.LF)
        ed.onDidChangeModelContent(() => {
          const v = ed.getValue()
          emitted.current.add(v)
          changeRef.current(v)
        })
        editor.current = ed
        setReady(true)
      })
      .catch(() => setFailed(true))
    return () => {
      disposed = true
      editor.current?.getModel()?.dispose()
      editor.current?.dispose()
      editor.current = null
    }
    // Created once per language; outside value changes are applied below.
  }, [language])

  useEffect(() => {
    const ed = editor.current
    if (!ed) return
    if (ed.getValue() === value) emitted.current.clear()
    // A value this editor sent earlier arrives late while typing fast; only a change from outside replaces the text.
    else if (!emitted.current.has(value)) {
      emitted.current.clear()
      ed.setValue(value)
    }
  }, [value, ready])

  const paramKey = (params ?? []).join(',')
  useEffect(() => {
    if (language === 'javascript' && params) void loadMonaco().then((m) => m.setJsParams(params))
  }, [language, paramKey])

  if (failed)
    return (
      <textarea
        className={`mono code-fallback ${className}`}
        style={style}
        spellCheck={false}
        placeholder={placeholder}
        readOnly={readOnly}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    )

  return (
    <div className={`code-editor-box ${className}`} style={style}>
      {!ready && <pre className="mono code-loading">{value || placeholder}</pre>}
      <div ref={box} className="code-editor-host" />
    </div>
  )
}
