import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { formatBytes } from '../../shared/checkTree'
import type {
  BrowserUpload,
  DeviceTabPark,
  FileTabSnapshot,
  RemoteEntry,
  RemoteListing,
  TransferProgress
} from '../../shared/types'
import { api, errorText } from './api'
import FilePreview, { confirmPreviewSize, previewKind, type FilePreviewHandle } from './FilePreview'
import {
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  FolderIcon,
  FollowDirIcon,
  HomeIcon,
  RefreshIcon,
  UpIcon,
  UploadIcon
} from './icons'

export interface FileBrowserHandle {
  park(): Pick<DeviceTabPark, 'filesPath' | 'preview'>
}

interface Props {
  deviceId: string
  online: boolean
  hidden: boolean
  /** Latest working directory reported by the terminal (OSC 7), when available. */
  terminalCwd?: string | null
  /** Types `cd <folder>` into the terminal. */
  onCd(path: string): void
  /** Folder / open preview restored after the device tab was dragged here. */
  restore?: Pick<DeviceTabPark, 'filesPath' | 'preview'> | null
  ref?: Ref<FileBrowserHandle>
}

type Status = {
  kind: 'busy' | 'ok' | 'error'
  text: string
  openDir?: string
  /** Live file/byte progress while uploading or downloading. */
  progress?: TransferProgress
}
type Menu = { x: number; y: number; onItem: boolean }

const transferLabel = (verb: string, p: TransferProgress): string => {
  const files =
    p.filesTotal > 0 ? `${p.filesDone} of ${p.filesTotal} file${p.filesTotal === 1 ? '' : 's'}` : 'files…'
  const bytes =
    p.bytesTotal > 0 ? ` · ${formatBytes(p.bytesDone)} / ${formatBytes(p.bytesTotal)}` : ''
  return `${verb} ${files}${bytes}`
}

const HIDDEN_KEY = 'jm.showHiddenFiles'
const FOLLOW_KEY = 'jm.followTerminalDir'
/** Dragging out copies to a temporary folder first; beyond this the user should use Download… instead. */
const DRAG_MAX_BYTES = 200 * 1024 * 1024
/** A pause longer than this starts a new type-to-select search. */
const TYPE_RESET_MS = 1000

const join = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`)
const parent = (dir: string): string => dir.slice(0, dir.lastIndexOf('/')) || '/'

/** Walk a Chrome drop, including folders (`webkitGetAsEntry`). Empty folders are kept as `name/`. */
async function uploadsFromDrop(entries: FileSystemEntry[], fallback: File[]): Promise<BrowserUpload[]> {
  if (entries.length === 0) return fallback.map((file) => ({ path: file.webkitRelativePath || file.name, file }))
  const out: BrowserUpload[] = []
  const readDir = (dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> =>
    new Promise((resolve, reject) => {
      const reader = dir.createReader()
      const all: FileSystemEntry[] = []
      const next = (): void => {
        reader.readEntries((batch) => {
          if (batch.length === 0) resolve(all)
          else {
            all.push(...batch)
            next()
          }
        }, reject)
      }
      next()
    })
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      out.push({ path: prefix, file })
      return
    }
    if (!entry.isDirectory) return
    const kids = await readDir(entry as FileSystemDirectoryEntry)
    if (kids.length === 0) out.push({ path: `${prefix}/` })
    else for (const kid of kids) await walk(kid, `${prefix}/${kid.name}`)
  }
  for (const entry of entries) await walk(entry, entry.name)
  return out
}

function chromeDownloadUrl(deviceId: string, remotePaths: string[]): string {
  const q = new URLSearchParams()
  q.set('device', deviceId)
  for (const p of remotePaths) q.append('path', p)
  return `${location.origin}/api/download?${q}`
}

const samePreviewSnap = (a?: FileTabSnapshot, b?: FileTabSnapshot): boolean => {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'text' && b.kind === 'text') {
    return a.text === b.text && a.draft === b.draft && a.mtime === b.mtime
  }
  return true
}

/** Set while our own files are being dragged out, so dropping them back on a list doesn't upload them. */
let draggingOut = false

/** Left side bar of the device screen: browse the device's folders over SFTP, preview, rename, download, upload. */
export default function FileBrowser({ deviceId, online, hidden, terminalCwd, onCd, restore, ref }: Props): React.JSX.Element {
  const [listing, setListing] = useState<RemoteListing | null>(null)
  const [pathInput, setPathInput] = useState(() => restore?.filesPath ?? '~')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1')
  const [followTerminal, setFollowTerminal] = useState(() => localStorage.getItem(FOLLOW_KEY) === '1')
  const [selected, setSelected] = useState<string[]>([])
  /** Where Shift+click / Shift+arrow ranges start. */
  const [anchor, setAnchor] = useState<string | null>(null)
  /** The row the keyboard is on. */
  const [cursor, setCursor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ name: string; value: string } | null>(null)
  const [preview, setPreview] = useState<(RemoteEntry & { fullPath?: string }) | null>(() =>
    restore?.preview
      ? {
          name: restore.preview.name,
          kind: 'file',
          size: restore.preview.size,
          mtime: 0,
          fullPath: restore.preview.path
        }
      : null
  )
  const [previewSnapshot, setPreviewSnapshot] = useState<FileTabSnapshot | undefined>(() => restore?.preview?.snapshot)
  const [previewSeed, setPreviewSeed] = useState<FileTabSnapshot | undefined>(() => restore?.preview?.snapshot)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<FilePreviewHandle>(null)
  const request = useRef(0)
  const typed = useRef({ text: '', at: 0 })
  const typedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const listingPath = useRef<string | null>(restore?.filesPath ?? null)
  const restorePath = useRef(restore?.filesPath)
  /** What's been typed to select a row, shown briefly; `miss` when nothing matches. */
  const [typedShown, setTypedShown] = useState<{ text: string; miss: boolean } | null>(null)

  const previewState = useRef({ preview, listing, previewSnapshot })
  previewState.current = { preview, listing, previewSnapshot }

  useImperativeHandle(ref, () => ({
    park() {
      const filesPath = listingPath.current ?? undefined
      const { preview: open, listing: list, previewSnapshot: snap } = previewState.current
      if (!open) return { filesPath }
      const path = open.fullPath ?? (list ? join(list.path, open.name) : undefined)
      if (!path) return { filesPath }
      return {
        filesPath,
        preview: {
          path,
          name: open.name,
          size: open.size,
          snapshot: previewRef.current?.snapshot() ?? snap
        }
      }
    }
  }))

  const selectOnly = (name: string | null): void => {
    setSelected(name ? [name] : [])
    setAnchor(name)
    setCursor(name)
  }

  const load = useCallback(async (dir: string, select: string | null = null): Promise<void> => {
    const id = ++request.current
    setLoading(true)
    try {
      const next = await api.listFiles(deviceId, dir)
      if (id !== request.current) return
      listingPath.current = next.path
      setListing(next)
      setPathInput(next.path)
      setSelected(select ? [select] : [])
      setAnchor(select)
      setCursor(select)
      setRenaming(null)
      setError(null)
      typed.current = { text: '', at: 0 }
      setTypedShown(null)
    } catch (err) {
      if (id !== request.current) return
      setError(errorText(err))
      setPathInput(listingPath.current ?? dir)
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [deviceId])

  /** User-driven navigation turns off “follow terminal” so browsing isn't yanked back. */
  const browse = (dir: string, select: string | null = null): void => {
    if (followTerminal) {
      localStorage.setItem(FOLLOW_KEY, '0')
      setFollowTerminal(false)
    }
    void load(dir, select)
  }

  const current = listing?.path
  useEffect(() => {
    if (online) void load(current ?? restorePath.current ?? '~')
    // Reload only when the device comes (back) online.
  }, [online])

  useEffect(() => {
    if (!followTerminal || !terminalCwd || !online) return
    if (listingPath.current === terminalCwd) return
    void load(terminalCwd)
  }, [followTerminal, terminalCwd, online, load])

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
    if (cursor) listRef.current?.querySelector('.file-row.cursor')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const entries = (listing?.entries ?? []).filter((e) => showHidden || !e.name.startsWith('.'))
  const chosen = entries.filter((e) => selected.includes(e.name))
  const busy = status?.kind === 'busy'
  const focusList = (): void => listRef.current?.focus()

  const paths = (list: RemoteEntry[]): string[] => (listing ? list.map((e) => join(listing.path, e.name)) : [])

  const download = async (list: RemoteEntry[]): Promise<void> => {
    if (list.length === 0) return
    const label = list.length === 1 ? list[0].name : `${list.length} items`
    setStatus({ kind: 'busy', text: `Downloading ${label}…` })
    try {
      const t = await api.downloadFiles(deviceId, paths(list), (p) => {
        setStatus({ kind: 'busy', text: transferLabel('Downloading', p), progress: p })
      })
      setStatus(t ? { kind: 'ok', text: `Saved ${label} (${formatBytes(t.bytes)}) to ${t.dir}`, openDir: t.dir } : null)
    } catch (err) {
      setStatus({ kind: 'error', text: `Download failed: ${errorText(err)}` })
    }
  }

  /** Text and images open in the preview; for other files it asks which viewer to use (or to download). */
  const openPreview = (e: RemoteEntry): void => {
    const kind = previewKind(e.name)
    if (kind && !confirmPreviewSize(e.name, e.size, kind)) return
    setPreviewSeed(undefined)
    setPreviewSnapshot(undefined)
    setPreview(e)
  }

  const open = (e: RemoteEntry): void => {
    if (!listing) return
    if (e.kind === 'dir') browse(join(listing.path, e.name))
    else openPreview(e)
  }

  const up = (): void => {
    if (listing && listing.path !== '/') browse(parent(listing.path), listing.path.slice(listing.path.lastIndexOf('/') + 1))
  }

  const pickBrowserFiles = (): Promise<File[]> =>
    new Promise((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.multiple = true
      input.onchange = () => resolve([...(input.files ?? [])])
      input.oncancel = () => resolve([])
      input.click()
    })

  const uploadBrowser = async (files: BrowserUpload[]): Promise<void> => {
    if (!listing || files.length === 0) return
    const dir = listing.path
    setStatus({ kind: 'busy', text: `Uploading ${files.length} item(s)…` })
    try {
      const t = await api.uploadBrowserFiles(deviceId, dir, files, (p) => {
        setStatus({ kind: 'busy', text: transferLabel('Uploading', p), progress: p })
      })
      setStatus({ kind: 'ok', text: `Uploaded ${t.files} file(s), ${formatBytes(t.bytes)}, to ${dir}` })
      if (listing.path === dir) void load(dir, selected[0] ?? null)
    } catch (err) {
      setStatus({ kind: 'error', text: `Upload failed: ${errorText(err)}` })
    }
  }

  const uploadInto = async (local?: string[]): Promise<void> => {
    if (!listing) return
    if (window.corralWeb) {
      const files = local ? [] : await pickBrowserFiles()
      if (!local) await uploadBrowser(files.map((file) => ({ path: file.name, file })))
      return
    }
    const dir = listing.path
    setStatus({ kind: 'busy', text: local ? `Uploading ${local.length} item(s)…` : 'Choose files to upload…' })
    try {
      const t = await api.uploadFiles(deviceId, dir, local, (p) => {
        setStatus({ kind: 'busy', text: transferLabel('Uploading', p), progress: p })
      })
      if (!t) return setStatus(null)
      setStatus({ kind: 'ok', text: `Uploaded ${t.files} file(s), ${formatBytes(t.bytes)}, to ${dir}` })
      if (listing.path === dir) void load(dir, selected[0] ?? null)
    } catch (err) {
      setStatus({ kind: 'error', text: `Upload failed: ${errorText(err)}` })
    }
  }

  const copyPaths = (list: RemoteEntry[]): void => {
    if (!listing) return
    void navigator.clipboard.writeText(list.length ? paths(list).join('\n') : listing.path)
    setStatus({ kind: 'ok', text: list.length > 1 ? `${list.length} paths copied.` : 'Path copied.' })
  }

  const startRename = (name: string): void => {
    selectOnly(name)
    setRenaming({ name, value: name })
  }

  const renamingRef = useRef(renaming)
  renamingRef.current = renaming
  const commitRename = async (): Promise<void> => {
    const r = renamingRef.current
    if (!r || !listing) return
    renamingRef.current = null
    const { name } = r
    const value = r.value.trim()
    setRenaming(null)
    focusList()
    if (!value || value === name) return
    if (value.includes('/') || value === '.' || value === '..') {
      setStatus({ kind: 'error', text: `"${value}" is not a valid name.` })
      return
    }
    if (listing.entries.some((e) => e.name === value)) {
      setStatus({ kind: 'error', text: `${value} already exists in this folder.` })
      return
    }
    try {
      await api.renameFile(deviceId, join(listing.path, name), join(listing.path, value))
      setStatus({ kind: 'ok', text: `Renamed ${name} to ${value}.` })
      await load(listing.path, value)
    } catch (err) {
      setStatus({ kind: 'error', text: `Rename failed: ${errorText(err)}` })
    }
  }

  const clickRow = (ev: React.MouseEvent, e: RemoteEntry): void => {
    if (ev.shiftKey && anchor) {
      const names = entries.map((x) => x.name)
      const [a, b] = [names.indexOf(anchor), names.indexOf(e.name)].sort((x, y) => x - y)
      const range = names.slice(Math.max(0, a), b + 1)
      setSelected(ev.ctrlKey ? [...new Set([...selected, ...range])] : range)
      setCursor(e.name)
    } else if (ev.ctrlKey || ev.metaKey) {
      setSelected(selected.includes(e.name) ? selected.filter((n) => n !== e.name) : [...selected, e.name])
      setAnchor(e.name)
      setCursor(e.name)
    } else {
      selectOnly(e.name)
    }
  }

  const onKeyDown = (ev: React.KeyboardEvent): void => {
    if (renaming || entries.length === 0) {
      if (ev.key === 'Backspace' && !renaming) up()
      return
    }
    const names = entries.map((e) => e.name)
    const at = cursor ? names.indexOf(cursor) : -1
    const moveTo = (i: number): void => {
      const name = names[Math.max(0, Math.min(names.length - 1, i))]
      if (ev.shiftKey) {
        const from = anchor ? names.indexOf(anchor) : at
        const [a, b] = [Math.max(0, from), names.indexOf(name)].sort((x, y) => x - y)
        setSelected(names.slice(a, b + 1))
        setAnchor(anchor ?? names[Math.max(0, from)])
        setCursor(name)
      } else selectOnly(name)
    }
    const typing = Date.now() - typed.current.at <= TYPE_RESET_MS && typed.current.text !== ''
    if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.key !== ' ' || typing)) {
      ev.preventDefault()
      return typeToSelect(typing ? typed.current.text + ev.key : ev.key, names, at)
    }
    if (ev.key === 'Backspace' && typing) {
      ev.preventDefault()
      return typeToSelect(typed.current.text.slice(0, -1), names, at)
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a') {
      ev.preventDefault()
      setSelected(names)
      return
    }
    switch (ev.key) {
      case 'ArrowDown':
        ev.preventDefault()
        return moveTo(at + 1)
      case 'ArrowUp':
        ev.preventDefault()
        return moveTo(at < 0 ? 0 : at - 1)
      case 'Home':
        ev.preventDefault()
        return moveTo(0)
      case 'End':
        ev.preventDefault()
        return moveTo(names.length - 1)
      case 'Enter':
        if (chosen.length === 1) open(chosen[0])
        return
      case 'Backspace':
        ev.preventDefault()
        return up()
      case 'F2':
        ev.preventDefault()
        if (chosen.length === 1) startRename(chosen[0].name)
        else if (cursor && chosen.length === 0) startRename(cursor)
        return
      case 'Delete':
        ev.preventDefault()
        if (chosen.length > 0) void remove(chosen)
        return
      case 'Escape':
        setSelected([])
        return
    }
  }

  const remove = async (list: RemoteEntry[]): Promise<void> => {
    if (!listing || list.length === 0 || busy) return
    const label =
      list.length === 1
        ? list[0].kind === 'dir'
          ? `"${list[0].name}" and everything in it`
          : `"${list[0].name}"`
        : `${list.length} items`
    if (!confirm(`Delete ${label} from the device? This cannot be undone.`)) return
    setStatus({ kind: 'busy', text: `Deleting ${list.length === 1 ? list[0].name : `${list.length} items`}…` })
    try {
      await api.removeFiles(deviceId, paths(list))
      setStatus({ kind: 'ok', text: `Deleted ${list.length === 1 ? list[0].name : `${list.length} items`}.` })
      await load(listing.path)
    } catch (err) {
      setStatus({ kind: 'error', text: `Delete failed: ${errorText(err)}` })
      await load(listing.path, selected[0] ?? null)
    }
  }

  /**
   * Explorer-style type to select: the first name starting with the typed text, from the current row on.
   * Pressing one letter again moves to the next name starting with it. Falls back to names containing the text.
   */
  const typeToSelect = (text: string, names: string[], at: number): void => {
    typed.current = { text, at: Date.now() }
    clearTimeout(typedTimer.current)
    typedTimer.current = setTimeout(() => setTypedShown(null), TYPE_RESET_MS)
    if (!text) return setTypedShown(null)
    const query = text.toLowerCase()
    const repeat = [...query].every((c) => c === query[0])
    const prefix = repeat ? query[0] : query
    // A new or repeated letter moves on from the current row; a longer prefix may keep it.
    const start = repeat ? at + 1 : Math.max(0, at)
    const lower = names.map((n) => n.toLowerCase())
    const find = (test: (n: string) => boolean): number => {
      for (let i = 0; i < names.length; i++) {
        const idx = (start + i) % names.length
        if (test(lower[idx])) return idx
      }
      return -1
    }
    let found = find((n) => n.startsWith(prefix))
    if (found < 0) found = find((n) => n.includes(query))
    if (found >= 0) selectOnly(names[found])
    setTypedShown({ text, miss: found < 0 })
  }
  useEffect(() => () => clearTimeout(typedTimer.current), [])

  const dragOut = (ev: React.DragEvent, e: RemoteEntry): void => {
    if (busy || renaming) return
    const list = selected.includes(e.name) ? chosen : [e]
    if (!selected.includes(e.name)) selectOnly(e.name)
    const known = list.reduce((n, x) => n + (x.kind === 'file' ? x.size : 0), 0)
    if (known > DRAG_MAX_BYTES) {
      ev.preventDefault()
      setStatus({ kind: 'error', text: `Too large to drag (${formatBytes(known)}). Use Download… instead.` })
      return
    }
    if (window.corralWeb) {
      const remote = paths(list)
      const one = list.length === 1
      const zip = !one || list[0].kind === 'dir'
      const filename = (!one ? 'download.zip' : zip ? `${list[0].name}.zip` : list[0].name).replace(/:/g, '_')
      const mime = zip ? 'application/zip' : 'application/octet-stream'
      ev.dataTransfer.effectAllowed = 'copy'
      ev.dataTransfer.setData('DownloadURL', `${mime}:${filename}:${chromeDownloadUrl(deviceId, remote)}`)
      ev.dataTransfer.setData('text/plain', filename)
      draggingOut = true
      setStatus({ kind: 'busy', text: `Drop ${filename} where you want it.` })
      return
    }
    ev.preventDefault()
    const label = list.length === 1 ? list[0].name : `${list.length} items`
    setStatus({ kind: 'busy', text: `Preparing ${label}… keep the mouse button down, then drop into a folder.` })
    draggingOut = true
    api
      .dragFiles(deviceId, paths(list), (p) => {
        setStatus({
          kind: 'busy',
          text: `${transferLabel('Preparing', p)} · keep the mouse button down`,
          progress: p
        })
      })
      .then(() => setStatus(null))
      .catch((err) => setStatus({ kind: 'error', text: `Drag failed: ${errorText(err)}` }))
      .finally(() => (draggingOut = false))
  }

  const single = chosen.length === 1 ? chosen[0] : null

  return (
    <aside className="files" hidden={hidden}>
      <div className="files-bar">
        <button className="icon-button" title="Up one folder (Backspace)" disabled={!online || !listing || listing.path === '/'} onClick={up}>
          <UpIcon size={16} />
        </button>
        <button className="icon-button" title="Home folder" disabled={!online} onClick={() => browse('~')}>
          <HomeIcon size={16} />
        </button>
        <button
          className="icon-button"
          title="Refresh"
          disabled={!online || loading}
          onClick={() => void load(listing?.path ?? '~', selected[0] ?? null)}
        >
          <RefreshIcon size={16} />
        </button>
        <button
          className="icon-button"
          title="Upload files into this folder (or drop files here)"
          disabled={!online || !listing || busy}
          onClick={() => void uploadInto()}
        >
          <UploadIcon size={16} />
        </button>
        <button
          className="icon-button"
          title={chosen.length > 1 ? `Download the ${chosen.length} selected items to this PC` : 'Download the selected item to this PC'}
          aria-label="Download selected"
          disabled={!online || chosen.length === 0 || busy}
          onClick={() => void download(chosen)}
        >
          <DownloadIcon size={16} />
        </button>
        <div className="spacer" />
        <button
          className={`icon-button ${followTerminal ? 'on' : ''}`}
          title={
            followTerminal
              ? 'Following the terminal folder (click to stop)'
              : 'Follow terminal directory (show the folder the shell is in)'
          }
          aria-pressed={followTerminal}
          aria-label="Follow terminal directory"
          disabled={!online}
          onClick={() => {
            const next = !followTerminal
            localStorage.setItem(FOLLOW_KEY, next ? '1' : '0')
            setFollowTerminal(next)
          }}
        >
          <FollowDirIcon size={16} />
        </button>
        <button
          className={`icon-button ${showHidden ? 'on' : ''}`}
          title={showHidden ? 'Hidden files shown (click to hide)' : 'Hidden files not shown (click to show)'}
          aria-pressed={showHidden}
          onClick={() => {
            localStorage.setItem(HIDDEN_KEY, showHidden ? '0' : '1')
            setShowHidden(!showHidden)
          }}
        >
          {showHidden ? <EyeIcon size={16} /> : <EyeOffIcon size={16} />}
        </button>
      </div>
      <form
        className="files-path"
        onSubmit={(e) => {
          e.preventDefault()
          if (pathInput.trim()) browse(pathInput.trim())
        }}
      >
        <input
          className="mono"
          value={pathInput}
          title={listing?.path}
          spellCheck={false}
          disabled={!online}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setPathInput(listing?.path ?? '~')}
        />
      </form>
      <div
        ref={listRef}
        className={`files-list ${dragOver ? 'drag-over' : ''} ${loading ? 'loading-list' : ''}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && e.button === 0) setSelected([])
        }}
        onContextMenu={(e) => {
          if (!online || !listing) return
          e.preventDefault()
          setSelected([])
          setMenu({ x: e.clientX, y: e.clientY, onItem: false })
        }}
        onDragOver={(e) => {
          if (draggingOut || !online || !listing || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDragOver(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          if (draggingOut) return
          if (window.corralWeb) {
            const entries = [...e.dataTransfer.items]
              .map((item) => item.webkitGetAsEntry?.() ?? null)
              .filter((entry): entry is FileSystemEntry => entry != null)
            const fallback = [...e.dataTransfer.files]
            if ((entries.length > 0 || fallback.length > 0) && !busy) {
              void uploadsFromDrop(entries, fallback)
                .then((files) => uploadBrowser(files))
                .catch((err) => setStatus({ kind: 'error', text: `Upload failed: ${errorText(err)}` }))
            }
            return
          }
          const local = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean)
          if (local.length > 0 && !busy) void uploadInto(local)
        }}
      >
        {!online && <div className="files-note muted small">Device not connected</div>}
        {online && error && <div className="files-note msg-error small">{error}</div>}
        {online && !listing && !error && <div className="files-note muted small">Loading…</div>}
        {online && listing && listing.path !== '/' && (
          <div
            className="file-row dir parent-row"
            title={`Up to ${parent(listing.path)}`}
            onClick={() => setSelected([])}
            onDoubleClick={up}
            onContextMenu={(ev) => {
              ev.preventDefault()
              ev.stopPropagation()
            }}
          >
            <FolderIcon size={15} />
            <span className="file-name">..</span>
          </div>
        )}
        {online && listing && entries.length === 0 && !error && <div className="files-note muted small">Empty folder</div>}
        {online &&
          entries.map((e) => (
            <div
              key={e.name}
              className={`file-row ${e.kind} ${selected.includes(e.name) ? 'selected' : ''} ${e.name === cursor ? 'cursor' : ''}`}
              title={`${e.name}${e.link ? ' (link)' : ''}\n${e.kind === 'dir' ? 'Folder' : formatBytes(e.size)}${e.mtime ? ` · ${new Date(e.mtime * 1000).toLocaleString()}` : ''}`}
              draggable={renaming?.name !== e.name}
              onDragStart={(ev) => dragOut(ev, e)}
              onDragEnd={() => {
                if (!window.corralWeb) return
                draggingOut = false
                setStatus((s) => (s?.kind === 'busy' ? null : s))
              }}
              onClick={(ev) => clickRow(ev, e)}
              onDoubleClick={(ev) => !ev.ctrlKey && !ev.shiftKey && open(e)}
              onContextMenu={(ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                if (!selected.includes(e.name)) selectOnly(e.name)
                setMenu({ x: ev.clientX, y: ev.clientY, onItem: true })
              }}
            >
              {e.kind === 'dir' ? <FolderIcon size={15} /> : <FileIcon size={15} />}
              {renaming?.name === e.name ? (
                <input
                  className="file-rename"
                  autoFocus
                  spellCheck={false}
                  value={renaming.value}
                  onFocus={(ev) => {
                    const dot = e.kind === 'dir' ? -1 : renaming.value.lastIndexOf('.')
                    ev.currentTarget.setSelectionRange(0, dot > 0 ? dot : renaming.value.length)
                  }}
                  onChange={(ev) => setRenaming({ name: e.name, value: ev.target.value })}
                  onClick={(ev) => ev.stopPropagation()}
                  onDoubleClick={(ev) => ev.stopPropagation()}
                  onKeyDown={(ev) => {
                    ev.stopPropagation()
                    if (ev.key === 'Enter') void commitRename()
                    if (ev.key === 'Escape') {
                      setRenaming(null)
                      focusList()
                    }
                  }}
                  onBlur={() => void commitRename()}
                />
              ) : (
                <span className={`file-name ${e.link ? 'link' : ''}`}>{e.name}</span>
              )}
              {e.kind === 'file' && renaming?.name !== e.name && <span className="file-size">{formatBytes(e.size)}</span>}
            </div>
          ))}
      </div>
      {typedShown && (
        <div className={`files-typeahead ${typedShown.miss ? 'miss' : ''}`} title={typedShown.miss ? 'No match' : undefined}>
          {typedShown.text}
        </div>
      )}
      {status && (
        <div
          className={`files-status small ${status.kind === 'error' ? 'msg-error' : status.kind === 'ok' ? 'msg-ok' : 'muted'} ${status.progress ? 'with-progress' : ''}`}
        >
          <div className="files-status-row">
            <span title={status.text}>{status.text}</span>
            {status.openDir && (
              <button className="link" onClick={() => void api.openLocalPath(status.openDir!)}>
                Open folder
              </button>
            )}
            {!busy && (
              <button className="link" title="Dismiss" onClick={() => setStatus(null)}>
                ×
              </button>
            )}
          </div>
          {status.progress && status.progress.filesTotal > 0 && (
            <div
              className="files-transfer-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={status.progress.filesTotal}
              aria-valuenow={status.progress.filesDone}
              aria-label={`${status.progress.filesDone} of ${status.progress.filesTotal} files`}
            >
              <div
                style={{
                  width: `${Math.max(
                    2,
                    Math.min(
                      100,
                      status.progress.bytesTotal > 0
                        ? (status.progress.bytesDone / status.progress.bytesTotal) * 100
                        : (status.progress.filesDone / status.progress.filesTotal) * 100
                    )
                  )}%`
                }}
              />
            </div>
          )}
        </div>
      )}
      {selected.length > 1 && !status && <div className="files-status small muted">{selected.length} selected</div>}
      {menu && (
        <div
          ref={menuRef}
          className="context-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 200) }}
          onClick={() => setMenu(null)}
        >
          {menu.onItem && single?.kind === 'dir' && <button onClick={() => open(single)}>Open</button>}
          {menu.onItem && single?.kind === 'file' && <button onClick={() => openPreview(single)}>Open</button>}
          {menu.onItem && (
            <button disabled={busy} onClick={() => void download(chosen)}>
              {chosen.length > 1 ? `Download ${chosen.length} items…` : 'Download…'}
            </button>
          )}
          {(!menu.onItem || single?.kind === 'dir') && (
            <button onClick={() => listing && onCd(single ? join(listing.path, single.name) : listing.path)}>Open in terminal</button>
          )}
          {menu.onItem && single && <button onClick={() => startRename(single.name)}>Rename (F2)</button>}
          {menu.onItem && (
            <button className="danger" disabled={busy || chosen.length === 0} onClick={() => void remove(chosen)}>
              {chosen.length > 1 ? `Delete ${chosen.length} items` : 'Delete'}
            </button>
          )}
          {!menu.onItem && (
            <button disabled={busy} onClick={() => void uploadInto()}>
              Upload files here…
            </button>
          )}
          <button onClick={() => copyPaths(menu.onItem ? chosen : [])}>{chosen.length > 1 ? 'Copy paths' : 'Copy path'}</button>
          {!menu.onItem && <button onClick={() => void load(listing!.path)}>Refresh</button>}
        </div>
      )}
      {preview && (
        <FilePreview
          key={preview.fullPath ?? `${listing?.path ?? ''}/${preview.name}`}
          ref={previewRef}
          deviceId={deviceId}
          path={preview.fullPath ?? (listing ? join(listing.path, preview.name) : preview.name)}
          name={preview.name}
          size={preview.size}
          snapshot={previewSeed}
          onClose={() => {
            setPreview(null)
            setPreviewSeed(undefined)
            setPreviewSnapshot(undefined)
            focusList()
          }}
          onDownload={() => void download([preview])}
          onSaved={() => listing && void load(listing.path, preview.name)}
          onSnapshot={(snap) => {
            setPreviewSnapshot((prev) => (samePreviewSnap(prev, snap) ? prev : snap))
          }}
        />
      )}
    </aside>
  )
}
