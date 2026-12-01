import fs from 'node:fs'
import path from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'

/** Bytes copied so far and in total. */
export type Progress = (done: number, total: number) => void

export interface Transferred {
  files: number
  bytes: number
}

interface FileItem {
  from: string
  to: string
  size: number
}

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

async function remoteMkdirp(sftp: SFTPWrapper, dir: string): Promise<void> {
  let current = dir.startsWith('/') ? '/' : ''
  for (const part of dir.split('/').filter(Boolean)) {
    current = current ? path.posix.join(current, part) : part
    const st = await remoteStat(sftp, current)
    if (st?.isDirectory()) continue
    if (st) throw new Error(`${current} on the device is a file, not a folder`)
    await call<void>((cb) => sftp.mkdir(current, cb))
  }
}

async function copyAll(
  items: FileItem[],
  copy: (item: FileItem, step: (done: number) => void) => Promise<void>,
  progress: Progress
): Promise<Transferred> {
  const total = items.reduce((n, f) => n + f.size, 0)
  let done = 0
  for (const item of items) {
    await copy(item, (n) => progress(done + n, total))
    done += item.size
    progress(done, total)
  }
  return { files: items.length, bytes: total }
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

  await remoteMkdirp(sftp, remoteDir)
  for (const d of dirs) await remoteMkdirp(sftp, path.posix.join(remoteDir, d))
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
    for (const entry of entries) {
      const childAbs = path.posix.join(abs, entry.filename)
      const childRel = path.join(rel, entry.filename)
      const attrs = entry.attrs.isSymbolicLink() ? await remoteStat(sftp, childAbs) : entry.attrs
      if (attrs?.isDirectory()) await walk(childAbs, childRel)
      else if (attrs?.isFile()) items.push({ from: childAbs, to: childRel, size: attrs.size })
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
