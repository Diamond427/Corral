import fs from 'node:fs'
import path from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'
import type { RemoteEntry, RemoteFileHead, RemoteListing } from '../shared/types'

/**
 * Bytes copied so far and in total, plus how many files are finished / how many there are.
 * `filesDone` / `filesTotal` are optional so older call sites (actions) can ignore them.
 */
export type Progress = (bytesDone: number, bytesTotal: number, filesDone?: number, filesTotal?: number) => void

export interface Transferred {
  files: number
  bytes: number
}

interface FileItem {
  from: string
  to: string
  size: number
}

/** How many files to put/get at once over one SFTP channel. */
const TRANSFER_CONCURRENCY = 8
/** How many symlink targets to resolve at once when listing a folder. */
const LIST_STAT_CONCURRENCY = 24

/** SFTP resolves relative paths against the login user's home, so `~/x` becomes `x`. */
export function sftpPath(p: string): string {
  const t = p.trim().replace(/\/+$/, '') || '/'
  if (t === '~') return '.'
  return t.startsWith('~/') ? t.slice(2) || '.' : t
}

function call<T>(fn: (cb: (err: Error | null | undefined, value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, value) => (err ? reject(err) : resolve(value))))
}

async function remoteStat(sftp: SFTPWrapper, p: string): Promise<Stats | null> {
  try {
    return await call<Stats>((cb) => sftp.stat(p, cb))
  } catch {
    return null
  }
}

/** Runs `worker` over `items` with at most `concurrency` in flight. */
async function mapPool<T>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return
  let next = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      await worker(items[i], i)
    }
  })
  await Promise.all(runners)
}

/**
 * Creates `dir` and its parents. `ensured` remembers paths already known to exist so a multi-file upload
 * does not re-stat the same parent for every file.
 */
async function remoteMkdirp(sftp: SFTPWrapper, dir: string, ensured: Set<string> = new Set()): Promise<void> {
  if (!dir || dir === '.' || ensured.has(dir)) return
  let current = dir.startsWith('/') ? '/' : ''
  for (const part of dir.split('/').filter(Boolean)) {
    current = current ? path.posix.join(current, part) : part
    if (ensured.has(current)) continue
    const st = await remoteStat(sftp, current)
    if (st?.isDirectory()) {
      ensured.add(current)
      continue
    }
    if (st) throw new Error(`${current} on the device is a file, not a folder`)
    await call<void>((cb) => sftp.mkdir(current, cb))
    ensured.add(current)
  }
}

async function copyAll(
  items: FileItem[],
  copy: (item: FileItem, step: (done: number) => void) => Promise<void>,
  progress: Progress
): Promise<Transferred> {
  const total = items.reduce((n, f) => n + f.size, 0)
  const filesTotal = items.length
  let completed = 0
  let filesDone = 0
  const inFlight = new Map<number, number>()
  const report = (): void => {
    let flying = 0
    for (const n of inFlight.values()) flying += n
    progress(completed + flying, total, filesDone, filesTotal)
  }
  progress(0, total, 0, filesTotal)
  await mapPool(items, TRANSFER_CONCURRENCY, async (item, i) => {
    inFlight.set(i, 0)
    await copy(item, (n) => {
      inFlight.set(i, n)
      report()
    })
    completed += item.size
    filesDone++
    inFlight.delete(i)
    report()
  })
  return { files: items.length, bytes: total }
}

/** Lists a device folder: folders first, then by name; symbolic links show what they point to. */
export async function listDir(sftp: SFTPWrapper, dir: string): Promise<RemoteListing> {
  const real = await call<string>((cb) => sftp.realpath(sftpPath(dir), cb))
  const raw = await call<{ filename: string; attrs: Stats }[]>((cb) => sftp.readdir(real, cb))
  const rows = raw.filter((e) => e.filename !== '.' && e.filename !== '..')
  const entries: RemoteEntry[] = new Array(rows.length)
  await mapPool(rows, LIST_STAT_CONCURRENCY, async ({ filename, attrs }, i) => {
    const link = attrs.isSymbolicLink()
    const target = link ? await remoteStat(sftp, path.posix.join(real, filename)) : attrs
    const kind = target?.isDirectory() ? 'dir' : target?.isFile() ? 'file' : 'other'
    entries[i] = { name: filename, kind, ...(link ? { link } : {}), size: target?.size ?? 0, mtime: (target ?? attrs).mtime ?? 0 }
  })
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  entries.sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || collator.compare(a.name, b.name))
  return { path: real, entries }
}

/** The first `max` bytes of a device file, for previews. */
export async function readHead(sftp: SFTPWrapper, file: string, max: number, progress?: Progress): Promise<RemoteFileHead> {
  const st = await remoteStat(sftp, file)
  if (!st) throw new Error(`${file} not found on the device`)
  if (!st.isFile()) throw new Error(`${file} is not a file`)
  const length = Math.min(st.size, max)
  if (length === 0) return { data: new Uint8Array(), size: st.size, mtime: st.mtime, truncated: false }
  const chunks: Buffer[] = []
  let done = 0
  await new Promise<void>((resolve, reject) => {
    sftp
      .createReadStream(file, { start: 0, end: length - 1 })
      .on('data', (c: Buffer) => {
        chunks.push(c)
        done += c.length
        progress?.(done, length)
      })
      .on('error', reject)
      .on('end', resolve)
      .on('close', resolve)
  })
  return { data: new Uint8Array(Buffer.concat(chunks)), size: st.size, mtime: st.mtime, truncated: length < st.size }
}

/** Thrown by `writeRemote` when the file changed on the device after it was read. */
export const CHANGED_ON_DEVICE = 'changed on the device since it was opened'

/**
 * Replaces the content of an existing device file, keeping its permissions. With `expectMtime`, refuses when the
 * file was modified since (someone else edited it).
 */
export async function writeRemote(
  sftp: SFTPWrapper,
  file: string,
  data: Uint8Array,
  expectMtime?: number
): Promise<{ size: number; mtime: number }> {
  const st = await remoteStat(sftp, file)
  if (!st) throw new Error(`${file} not found on the device`)
  if (!st.isFile()) throw new Error(`${file} is not a file`)
  if (expectMtime !== undefined && st.mtime !== expectMtime) throw new Error(`${path.posix.basename(file)} ${CHANGED_ON_DEVICE}`)
  await new Promise<void>((resolve, reject) => {
    // ssh2 chmods the file to `mode` after opening it; pass the current one so nothing changes.
    const out = sftp.createWriteStream(file, { mode: st.mode & 0o7777 })
    out.on('error', reject).on('close', resolve)
    out.end(Buffer.from(data))
  })
  const after = await remoteStat(sftp, file)
  return { size: after?.size ?? data.length, mtime: after?.mtime ?? 0 }
}

/** Renames a device file or folder; refuses to replace an existing one. */
export async function renameRemote(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  if (await remoteStat(sftp, to)) throw new Error(`${path.posix.basename(to)} already exists`)
  await call<void>((cb) => sftp.rename(from, to, cb))
}

/** Deletes a device file or folder (folders recursively). Refuses `/`. */
export async function removeRemote(sftp: SFTPWrapper, remote: string): Promise<void> {
  const p = remote.replace(/\/+$/, '') || '/'
  if (p === '/' || p === '.' || p === '..') throw new Error('Cannot delete that path')
  const st = await remoteStat(sftp, p)
  if (!st) throw new Error(`${path.posix.basename(p)} not found on the device`)
  if (st.isDirectory()) {
    const entries = await call<{ filename: string; attrs: Stats }[]>((cb) => sftp.readdir(p, cb))
    for (const entry of entries) {
      if (entry.filename === '.' || entry.filename === '..') continue
      await removeRemote(sftp, path.posix.join(p, entry.filename))
    }
    await call<void>((cb) => sftp.rmdir(p, cb))
  } else {
    await call<void>((cb) => sftp.unlink(p, cb))
  }
}

/** Copies a file or folder on this PC into `remoteDir` on the device, creating folders as needed. */
export async function upload(sftp: SFTPWrapper, local: string, remoteDir: string, progress: Progress): Promise<Transferred> {
  let st: fs.Stats
  try {
    st = fs.statSync(local)
  } catch {
    throw new Error(`${local} not found on this PC`)
  }
  const base = path.basename(local)
  const dirs: string[] = []
  const items: FileItem[] = []
  const walk = (abs: string, rel: string): void => {
    dirs.push(rel)
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name)
      const childRel = path.posix.join(rel, entry.name)
      if (entry.isDirectory()) walk(childAbs, childRel)
      else if (entry.isFile()) items.push({ from: childAbs, to: childRel, size: fs.statSync(childAbs).size })
    }
  }
  if (st.isDirectory()) walk(local, base)
  else items.push({ from: local, to: base, size: st.size })

  const ensured = new Set<string>()
  await remoteMkdirp(sftp, remoteDir, ensured)
  dirs.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  for (const d of dirs) await remoteMkdirp(sftp, path.posix.join(remoteDir, d), ensured)
  return copyAll(
    items,
    (item, step) =>
      call<void>((cb) => sftp.fastPut(item.from, path.posix.join(remoteDir, item.to), { step: (n) => step(n) }, cb)),
    progress
  )
}

/** Copies a file or folder on the device into `localDir` on this PC. */
export async function download(sftp: SFTPWrapper, remote: string, localDir: string, progress: Progress): Promise<Transferred> {
  const st = await remoteStat(sftp, remote)
  if (!st) throw new Error(`${remote} not found on the device`)
  const base = path.posix.basename(remote) || 'download'
  const dirs: string[] = []
  const items: FileItem[] = []
  const walk = async (abs: string, rel: string): Promise<void> => {
    dirs.push(rel)
    const entries = await call<{ filename: string; attrs: Stats }[]>((cb) => sftp.readdir(abs, cb))
    // Resolve symlink targets in parallel, then recurse into directories.
    const kids = await Promise.all(
      entries.map(async (entry) => {
        const childAbs = path.posix.join(abs, entry.filename)
        const attrs = entry.attrs.isSymbolicLink() ? await remoteStat(sftp, childAbs) : entry.attrs
        return { name: entry.filename, childAbs, attrs }
      })
    )
    for (const kid of kids) {
      const childRel = path.join(rel, kid.name)
      if (kid.attrs?.isDirectory()) await walk(kid.childAbs, childRel)
      else if (kid.attrs?.isFile()) items.push({ from: kid.childAbs, to: childRel, size: kid.attrs.size })
    }
  }
  if (st.isDirectory()) await walk(remote, base)
  else items.push({ from: remote, to: base, size: st.size })

  for (const d of [localDir, ...dirs.map((d) => path.join(localDir, d))]) fs.mkdirSync(d, { recursive: true })
  return copyAll(
    items,
    (item, step) =>
      call<void>((cb) => sftp.fastGet(item.from, path.join(localDir, item.to), { step: (n) => step(n) }, cb)),
    progress
  )
}
