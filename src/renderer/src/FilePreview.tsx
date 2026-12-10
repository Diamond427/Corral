import { useEffect, useRef, useState } from 'react'
import { formatBytes } from '../../shared/checkTree'
import { api, errorText } from './api'
import CodeEditor from './CodeEditor'
import { PopOutIcon } from './icons'
import Modal from './Modal'

export type PreviewKind = 'text' | 'image'

const MiB = 1024 * 1024
/** Above `warn` the user is asked first; text beyond `max` is cut, images beyond `max` are not previewed. */
export const PREVIEW_LIMITS: Record<PreviewKind, { warn: number; max: number }> = {
  text: { warn: 1 * MiB, max: 5 * MiB },
  image: { warn: 10 * MiB, max: 50 * MiB }
}

const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon'
}

/** Monaco language ids by extension. CSS and HTML are left out: their language services need workers we don't ship. */
const LANGUAGE_EXTENSIONS: Record<string, string[]> = {
  json: ['json', 'jsonc', 'json5', 'geojson', 'ipynb', 'code-workspace'],
  yaml: ['yaml', 'yml'],
  xml: ['xml', 'html', 'htm', 'xhtml', 'launch', 'urdf', 'xacro', 'sdf', 'world', 'plist', 'xsd', 'xsl', 'xslt', 'kml', 'gpx', 'xaml', 'csproj', 'qrc', 'ui'],
  markdown: ['md', 'markdown'],
  restructuredtext: ['rst'],
  python: ['py', 'pyw', 'pyi'],
  shell: ['sh', 'bash', 'zsh', 'ksh', 'bashrc', 'profile', 'zshrc'],
  powershell: ['ps1', 'psm1', 'psd1'],
  bat: ['bat', 'cmd'],
  javascript: ['js', 'mjs', 'cjs', 'jsx'],
  typescript: ['ts', 'mts', 'cts', 'tsx'],
  cpp: ['c', 'h', 'cpp', 'hpp', 'cc', 'cxx', 'hh', 'hxx', 'cu', 'cuh', 'ino'],
  csharp: ['cs'],
  java: ['java'],
  kotlin: ['kt', 'kts'],
  go: ['go'],
  rust: ['rs'],
  ruby: ['rb'],
  perl: ['pl', 'pm'],
  lua: ['lua'],
  php: ['php'],
  r: ['r'],
  swift: ['swift'],
  scala: ['scala'],
  dart: ['dart'],
  ini: ['ini', 'conf', 'cfg', 'cnf', 'service', 'socket', 'timer', 'mount', 'target', 'path', 'desktop', 'toml', 'properties', 'inf', 'env', 'gitconfig', 'editorconfig'],
  sql: ['sql'],
  dockerfile: ['dockerfile'],
  protobuf: ['proto'],
  graphql: ['graphql', 'gql'],
  hcl: ['tf', 'hcl']
}
const LANGUAGES: Record<string, string> = Object.fromEntries(
  Object.entries(LANGUAGE_EXTENSIONS).flatMap(([lang, exts]) => exts.map((ext) => [ext, lang]))
)

const TEXT_EXTENSIONS = new Set([
  ...Object.keys(LANGUAGES),
  ...['txt', 'text', 'log', 'csv', 'tsv', 'list', 'out', 'err', 'css', 'scss', 'cmake', 'mk', 'patch', 'diff', 'srt'],
  ...['rules', 'lock', 'pid', 'gitignore', 'gitattributes', 'dockerignore', 'nfo', 'tex', 'bib', 'pem', 'crt', 'cer'],
  ...['pub', 'csr', 'asc', 'md5', 'sha1', 'sha256', 'sum', 'names', 'map', 'po', 'vim', 'udev', 'repo', 'cnf']
])
const TEXT_NAMES =
  /^(readme|license|copying|changelog|authors|version|makefile|gnumakefile|kconfig|dockerfile|cmakelists\.txt|jenkinsfile|procfile|vagrantfile|hosts|hostname|fstab|crontab|environment|issue|motd|os-release|passwd|group|shells)$/i

const extension = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const VIEWER_KEY = 'jm.viewerByExtension'

/** Viewers the user chose for extensions the app doesn't know. */
function chosenViewers(): Record<string, PreviewKind> {
  try {
    return JSON.parse(localStorage.getItem(VIEWER_KEY) ?? '{}') as Record<string, PreviewKind>
  } catch {
    return {}
  }
}

function rememberViewer(ext: string, kind: PreviewKind): void {
  localStorage.setItem(VIEWER_KEY, JSON.stringify({ ...chosenViewers(), [ext]: kind }))
}

/** What the preview dialog shows for a file name; null: unknown, the dialog asks which viewer to use. */
export function previewKind(name: string): PreviewKind | null {
  const ext = extension(name)
  if (IMAGE_TYPES[ext]) return 'image'
  if (TEXT_EXTENSIONS.has(ext) || TEXT_NAMES.test(name)) return 'text'
  // Dotfiles such as .bashrc and .profile.
  if (name.startsWith('.') && !name.slice(1).includes('.')) return 'text'
  return (ext && chosenViewers()[ext]) || null
}

function languageOf(name: string): string {
  if (/^dockerfile$/i.test(name)) return 'dockerfile'
  if (/^vagrantfile$/i.test(name)) return 'ruby'
  // Dotfiles: .bashrc → bashrc, .env → env.
  if (name.startsWith('.') && !name.slice(1).includes('.')) return LANGUAGES[name.slice(1).toLowerCase()] ?? 'plaintext'
  return LANGUAGES[extension(name)] ?? 'plaintext'
}

/** Asks before previewing a large file; false: don't open it. */
export function confirmPreviewSize(name: string, size: number, kind: PreviewKind): boolean {
  const { warn, max } = PREVIEW_LIMITS[kind]
  if (kind === 'image' && size > max) {
    alert(`${name} is ${formatBytes(size)}, too large to preview. Download it instead.`)
    return false
  }
  if (size <= warn) return true
  const cut = kind === 'text' && size > max ? ` Only the first ${formatBytes(max)} will be shown.` : ''
  return confirm(`${name} is ${formatBytes(size)}. Large files are slow to preview.${cut}\n\nOpen it anyway?`)
}

const BOM = [0xef, 0xbb, 0xbf]

interface TextFile {
  /** As loaded, with LF line ends (the editor's). */
  text: string
  truncated: boolean
  mtime: number
  /** Saved back with CRLF line ends / a UTF-8 byte order mark when the file had them. */
  crlf: boolean
  bom: boolean
  /** Why it can't be edited, if so. */
  readOnly?: string
}

type State =
  | { kind: 'unknown' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | ({ kind: 'text' } & TextFile)
  | { kind: 'binary' }
  | { kind: 'image'; url: string; width?: number; height?: number }

function decodeText(data: Uint8Array, truncated: boolean, mtime: number): TextFile {
  const bom = BOM.every((b, i) => data[i] === b)
  let raw: string
  let readOnly = truncated ? 'Only part of the file is loaded, so it can\'t be edited.' : undefined
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    // A cut can split a character; anything else isn't UTF-8 and would be damaged by saving.
    raw = new TextDecoder('utf-8').decode(data)
    readOnly ??= 'The file is not UTF-8 text, so it can\'t be edited here.'
  }
  const crlfCount = raw.split('\r\n').length - 1
  const lfCount = raw.split('\n').length - 1
  return { text: raw.replace(/\r\n/g, '\n'), truncated, mtime, crlf: crlfCount > 0 && crlfCount * 2 >= lfCount, bom, readOnly }
}

function encodeText(text: string, file: TextFile): Uint8Array {
  const body = new TextEncoder().encode(file.crlf ? text.replace(/\n/g, '\r\n') : text)
  if (!file.bom) return body
  const out = new Uint8Array(body.length + 3)
  out.set(BOM)
  out.set(body, 3)
  return out
}

interface Props {
  deviceId: string
  path: string
  name: string
  size: number
  /** `page`: full-window tab (no dialog chrome / pop-out). */
  mode?: 'dialog' | 'page'
  /** When mode is page and this tab is hidden, skip Ctrl+S. */
  active?: boolean
  onClose(): void
  onDownload(): void
  /** After the file was saved (sizes in the list are out of date). */
  onSaved?(): void
  /** Page mode: parent asks before closing a dirty tab. */
  onDirtyChange?(dirty: boolean): void
}

/** Shows (and edits) a text file or shows an image from the device; for unknown types asks which viewer to use. */
export default function FilePreview({
  deviceId,
  path,
  name,
  size: listedSize,
  mode = 'dialog',
  active = true,
  onClose,
  onDownload,
  onSaved,
  onDirtyChange
}: Props): React.JSX.Element {
  const page = mode === 'page'
  const ext = extension(name)
  const [kind, setKind] = useState<PreviewKind | null>(() => previewKind(name))
  const [remember, setRemember] = useState(false)
  const [state, setState] = useState<State>(kind ? { kind: 'loading' } : { kind: 'unknown' })
  /** Share of the download done, 0–1; null when there's no line to show. */
  const [progress, setProgress] = useState<number | null>(kind ? 0 : null)
  const [size, setSize] = useState(listedSize)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [popping, setPopping] = useState(false)

  useEffect(() => {
    if (!kind) return
    let cancelled = false
    let url: string | null = null
    let hide: ReturnType<typeof setTimeout> | undefined
    setState({ kind: 'loading' })
    setProgress(0)
    const finish = (): void => {
      setProgress(1)
      hide = setTimeout(() => setProgress(null), 400)
    }
    api
      .readRemoteFile(deviceId, path, PREVIEW_LIMITS[kind].max, (done, total) => !cancelled && setProgress(total ? done / total : 1))
      .then(({ data, size, mtime, truncated }) => {
        if (cancelled) return
        finish()
        setSize(size)
        if (kind === 'image') {
          const type = IMAGE_TYPES[ext] ?? (/^\s*<(\?xml|svg)/.test(new TextDecoder().decode(data.subarray(0, 100))) ? 'image/svg+xml' : '')
          url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], type ? { type } : {}))
          return setState({ kind: 'image', url })
        }
        if (data.subarray(0, 8000).includes(0)) return setState({ kind: 'binary' })
        const file = decodeText(data, truncated, mtime)
        setDraft(file.text)
        setState({ kind: 'text', ...file })
      })
      .catch((err) => {
        if (cancelled) return
        setProgress(null)
        setState({ kind: 'error', message: errorText(err) })
      })
    return () => {
      cancelled = true
      clearTimeout(hide)
      if (url) URL.revokeObjectURL(url)
    }
  }, [deviceId, path, ext, kind])

  const text = state.kind === 'text' ? state : null
  const editable = !!text && !text.readOnly
  const dirty = editable && draft !== text.text

  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const view = (next: PreviewKind): void => {
    if (!confirmPreviewSize(name, size, next)) return
    if (remember && ext) rememberViewer(ext, next)
    setKind(next)
  }

  const save = async (overwrite = false): Promise<void> => {
    if (!text || !dirty || saving) return
    setSaving(true)
    setSaveError('')
    const content = draft
    try {
      const saved = await api.writeRemoteFile(deviceId, path, encodeText(content, text), overwrite ? undefined : text.mtime)
      setState({ ...text, text: content, mtime: saved.mtime })
      setSize(saved.size)
      onSaved?.()
    } catch (err) {
      const message = errorText(err)
      if (!overwrite && message.includes('changed on the device')) {
        setSaving(false)
        if (confirm(`${name} was changed on the device after you opened it.\n\nReplace it with your version?`)) return save(true)
        return
      }
      setSaveError(`Not saved: ${message}`)
    }
    setSaving(false)
  }

  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    if (!page || !active) return
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.code !== 'KeyS' && e.key.toLowerCase() !== 's')) return
      e.preventDefault()
      if (!e.repeat) void saveRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, active])

  const close = (): void => {
    if (!dirty || confirm(`Discard your changes to ${name}?`)) onClose()
  }

  const popOut = async (): Promise<void> => {
    if (popping) return
    if (dirty && !confirm(`Discard your changes to ${name} and open in a new window?`)) return
    setPopping(true)
    try {
      await api.popOutFile({ deviceId, path, name, size })
      onClose()
    } catch (err) {
      alert(errorText(err))
      setPopping(false)
    }
  }

  const info =
    state.kind === 'image' && state.width
      ? `${state.width} × ${state.height} px · ${formatBytes(size)}`
      : text?.truncated
        ? `First ${formatBytes(PREVIEW_LIMITS.text.max)} of ${formatBytes(size)}`
        : formatBytes(size)

  const title = dirty ? `${name} •` : name
  const body = (
    <>
      {state.kind === 'unknown' && (
        <div className="empty preview-unknown">
          <p>
            The app doesn't know what kind of file <b>{name}</b> is. Choose how to view it, or download it.
          </p>
          <div className="row">
            <button onClick={() => view('text')}>View as text</button>
            <button onClick={() => view('image')}>View as image</button>
            <button onClick={onDownload}>Download…</button>
          </div>
          {ext && (
            <label className="inline small muted">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Always open .{ext} files this way
            </label>
          )}
        </div>
      )}
      {state.kind === 'loading' && (
        <div className="empty muted">Loading… {progress ? `${Math.floor(progress * 100)}%` : ''}</div>
      )}
      {state.kind === 'error' && <div className="empty msg-error">{state.message}</div>}
      {state.kind === 'binary' && (
        <div className="empty muted">
          This file is not text, so it can't be shown here.
          <button onClick={onDownload}>Download…</button>
        </div>
      )}
      {text && (
        <>
          {text.readOnly && (
            <div className="preview-note small">
              {text.truncated
                ? `The file is ${formatBytes(size)}; only the first ${formatBytes(PREVIEW_LIMITS.text.max)} are shown and it can't be edited. Download it to see everything.`
                : text.readOnly}
            </div>
          )}
          <CodeEditor
            value={editable ? draft : text.text}
            onChange={setDraft}
            language={languageOf(name)}
            readOnly={!editable}
            height="fill"
          />
        </>
      )}
      {state.kind === 'image' && (
        <div className="preview-image">
          <img
            src={state.url}
            alt={name}
            onLoad={(e) => {
              const img = e.currentTarget
              setState((s) => (s.kind === 'image' ? { ...s, width: img.naturalWidth, height: img.naturalHeight } : s))
            }}
            onError={() => setState({ kind: 'error', message: 'The image could not be shown (damaged or unsupported).' })}
          />
        </div>
      )}
    </>
  )

  const foot = (
    <>
      {saveError ? (
        <span className="msg-error small dialog-error">{saveError}</span>
      ) : (
        <span className="preview-path mono muted small" title={path}>
          {path}
        </span>
      )}
      <div className="spacer" />
      <button onClick={onDownload}>Download…</button>
      {page ? (
        editable && (
          <button className="primary" disabled={!dirty || saving} title="Save to the device (Ctrl+S)" onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        )
      ) : editable ? (
        <>
          <button onClick={close}>Close</button>
          <button className="primary" disabled={!dirty || saving} title="Save to the device (Ctrl+S)" onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      ) : (
        <button className="primary" onClick={close}>
          Close
        </button>
      )}
    </>
  )

  const head = (
    <>
      <span className="muted small">{info}</span>
      {!page && (
        <button
          className="icon-button"
          title="Open as tab in a new window"
          aria-label="Open as tab in a new window"
          disabled={popping}
          onClick={() => void popOut()}
        >
          <PopOutIcon size={14} />
        </button>
      )}
    </>
  )

  if (page) {
    return (
      <div className="file-page" hidden={!active}>
        {progress != null && (
          <div className="modal-progress" role="progressbar" aria-valuenow={Math.round(progress * 100)}>
            <div style={{ width: `${Math.max(0, Math.min(1, progress)) * 100}%` }} />
          </div>
        )}
        <div className="file-page-head">
          <h3 title={path}>{title}</h3>
          <div className="modal-head-tools">{head}</div>
        </div>
        <div className="file-page-body">{body}</div>
        <div className="file-page-foot">{foot}</div>
      </div>
    )
  }

  return (
    <Modal title={title} className="preview-dialog code-dialog" onClose={close} onSave={() => void save()} progress={progress} head={head} foot={foot}>
      {body}
    </Modal>
  )
}
