import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker&inline'
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker&inline'
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker&inline'

// Inline (blob) workers: pages loaded from file:// cannot start workers from files.
;(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: (_id, label) =>
    label === 'typescript' || label === 'javascript' ? new TsWorker() : label === 'json' ? new JsonWorker() : new EditorWorker()
}

monaco.editor.defineTheme('jm-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0e1013',
    'editorGutter.background': '#0e1013',
    'editor.lineHighlightBackground': '#15181d',
    'editorLineNumber.foreground': '#4a515d',
    'editorLineNumber.activeForeground': '#8f97a3',
    'editorWidget.background': '#1c2027',
    'editorWidget.border': '#3a414d',
    'editorSuggestWidget.background': '#1c2027',
    'editorSuggestWidget.border': '#3a414d',
    'editorSuggestWidget.selectedBackground': '#1f2d40',
    'editorHoverWidget.background': '#1c2027',
    'editorHoverWidget.border': '#3a414d',
    'scrollbarSlider.background': '#2c323c99',
    'scrollbarSlider.hoverBackground': '#3c4350cc',
    'focusBorder': '#76b90066'
  }
})

const js = monaco.typescript.javascriptDefaults
js.setCompilerOptions({ target: monaco.typescript.ScriptTarget.ESNext, lib: ['es2022'], allowNonTsExtensions: true, allowJs: true })
// The code is the body of an async function: top-level return and await are fine.
js.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [1108, 1375, 1378] })
js.setEagerModelSync(true)

const GLOBALS = `
interface RunOptions {
  /** Run as root with the device's stored password. */
  sudo?: boolean
  /** Seconds (default 120). */
  timeout?: number
}
interface ExecResult { code: number; stdout: string; stderr: string }
/** The Jetson this runs on. */
declare const device: {
  readonly id: string
  readonly name: string
  readonly host: string
  readonly user: string
  /** Runs a shell command and returns its output (trimmed). Throws if the exit code is not 0. */
  run(command: string, options?: RunOptions): Promise<string>
  /** Runs a command and returns { code, stdout, stderr } without throwing. */
  exec(command: string, options?: RunOptions): Promise<ExecResult>
  /** The text of a file on the device. ~/ is the login user's home. */
  readFile(path: string, options?: RunOptions): Promise<string>
  /** Writes text to a file on the device (up to 64 KiB). */
  writeFile(path: string, text: string, options?: RunOptions): Promise<void>
  /** true if the file or folder exists. */
  exists(path: string, options?: RunOptions): Promise<boolean>
}
/** Adds a line to the output. */
declare function log(...values: unknown[]): void
/** Waits. */
declare function sleep(ms: number): Promise<void>
/** Puts text in single quotes for a shell command. */
declare function quote(text: string): string
/** All parameters as an object. */
declare const args: Readonly<Record<string, string>>
declare const console: { log(...v: unknown[]): void; info(...v: unknown[]): void; warn(...v: unknown[]): void; error(...v: unknown[]): void; debug(...v: unknown[]): void }
`
js.addExtraLib(GLOBALS, 'file:///jetson-manager/globals.d.ts')

let paramsLib: monaco.IDisposable | undefined
/** Declares the custom action's parameters for completion. */
export function setJsParams(names: string[]): void {
  paramsLib?.dispose()
  const decl = names.map((n) => `/** Parameter (text). */\ndeclare const ${n}: string`).join('\n')
  paramsLib = js.addExtraLib(decl, 'file:///jetson-manager/params.d.ts')
}

export { monaco }
