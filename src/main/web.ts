import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { decodeRpc, encodeRpc } from '../shared/rpcJson'
import type { WebStatus } from '../shared/types'
import { upgradeWebSocket, type WsSocket } from './ws'

const COOKIE = 'corral_web'
const LOGIN_WINDOW_MS = 60_000
const LOGIN_MAX_FAILS = 8

export interface WebRpcClient {
  id: string
  send(channel: string, ...args: unknown[]): void
}

export interface WebHost {
  rendererDir: string
  rendererUrl?: string
  vaultExists(): boolean
  isUnlocked(): boolean
  unlock(master: string): Promise<boolean>
  create(master: string): Promise<void>
  verify(master: string): Promise<boolean>
  dispatch(client: WebRpcClient, channel: string, args: unknown[]): Promise<unknown>
  send(client: WebRpcClient, channel: string, args: unknown[]): void
  onGone(client: WebRpcClient): void
  downloadFile(deviceId: string, remotePaths: string[]): Promise<{ name: string; data: Buffer; mime: string }>
  uploadFiles(
    deviceId: string,
    remoteDir: string,
    files: { name: string; data: Buffer }[],
    onProgress?: (done: number, total: number) => void
  ): Promise<{ files: number; bytes: number }>
  saveUpload(name: string, data: Buffer): Promise<string>
}

interface Session {
  token: string
}

let server: http.Server | null = null
let host: WebHost | null = null
let listenPort = 0
let lastError = ''
const sessions = new Map<string, Session>()
const sockets = new Set<WsSocket>()
const fails = new Map<string, { n: number; at: number }>()

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.wasm': 'application/wasm'
}

function lanUrls(port: number): string[] {
  const urls = [`http://127.0.0.1:${port}`]
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue
      urls.push(`http://${info.address}:${port}`)
    }
  }
  return urls
}

export function webStatus(): WebStatus {
  return {
    running: !!server,
    port: listenPort,
    urls: server ? lanUrls(listenPort) : [],
    error: lastError || undefined
  }
}

function cookieToken(req: http.IncomingMessage): string | undefined {
  const raw = req.headers.cookie
  if (!raw) return undefined
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === COOKIE) return decodeURIComponent(rest.join('='))
  }
  return undefined
}

function sessionOf(req: http.IncomingMessage): Session | undefined {
  const token = cookieToken(req)
  return token ? sessions.get(token) : undefined
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('Request too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function json(res: http.ServerResponse, status: number, body: unknown, extra?: http.OutgoingHttpHeaders): void {
  const data = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, ...extra })
  res.end(data)
}

function setSessionCookie(token: string): string {
  return `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`
}

function newSession(): string {
  const token = randomBytes(24).toString('hex')
  sessions.set(token, { token })
  return token
}

export function clearWebSessions(): void {
  sessions.clear()
  for (const sock of sockets) sock.close()
  sockets.clear()
}

function clientIp(req: http.IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown'
}

function loginBlocked(ip: string): boolean {
  const row = fails.get(ip)
  if (!row) return false
  if (Date.now() - row.at > LOGIN_WINDOW_MS) {
    fails.delete(ip)
    return false
  }
  return row.n >= LOGIN_MAX_FAILS
}

function noteFail(ip: string): void {
  const row = fails.get(ip)
  if (!row || Date.now() - row.at > LOGIN_WINDOW_MS) fails.set(ip, { n: 1, at: Date.now() })
  else row.n += 1
}

function parseMultipart(body: Buffer, contentType: string): { name: string; data: Buffer }[] {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
  const boundary = match?.[1] || match?.[2]
  if (!boundary) throw new Error('Missing upload boundary')
  const sep = Buffer.from(`--${boundary}`)
  const files: { name: string; data: Buffer }[] = []
  let start = body.indexOf(sep)
  while (start >= 0) {
    const next = body.indexOf(sep, start + sep.length)
    if (next < 0) break
    let part = body.subarray(start + sep.length, next)
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2)
    if (part.subarray(part.length - 2).toString() === '\r\n') part = part.subarray(0, part.length - 2)
    const split = part.indexOf('\r\n\r\n')
    if (split >= 0) {
      const headers = part.subarray(0, split).toString('utf8')
      const data = part.subarray(split + 4)
      const nameMatch = /filename="([^"]*)"/i.exec(headers) || /filename\*=UTF-8''([^;\r\n]+)/i.exec(headers)
      if (nameMatch) {
        const raw = decodeURIComponent(nameMatch[1].replace(/\\/g, '/'))
        const folder = raw.endsWith('/')
        const name = raw
          .split('/')
          .filter((p) => p && p !== '.' && p !== '..')
          .join('/')
        if (name) files.push({ name: folder ? `${name}/` : name, data })
      }
    }
    start = next
  }
  return files
}

async function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse, target: string): Promise<void> {
  const url = new URL(req.url ?? '/', target)
  const headers = { ...req.headers, host: url.host }
  await new Promise<void>((resolve, reject) => {
    const up = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: req.method, headers },
      (pr) => {
        res.writeHead(pr.statusCode ?? 502, pr.headers)
        pr.pipe(res)
        pr.on('end', resolve)
      }
    )
    up.on('error', reject)
    req.pipe(up)
  })
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, root: string): void {
  const url = new URL(req.url ?? '/', 'http://corral.local')
  let rel = decodeURIComponent(url.pathname)
  if (rel === '/') rel = '/index.html'
  const file = path.normalize(path.join(root, rel))
  if (!file.startsWith(path.normalize(root))) {
    res.writeHead(403)
    res.end()
    return
  }
  const send = (target: string): void => {
    fs.readFile(target, (err, data) => {
      if (err) {
        fs.readFile(path.join(root, 'index.html'), (err2, html) => {
          if (err2) {
            res.writeHead(404)
            res.end('Not found')
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(html)
        })
        return
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream' })
      res.end(data)
    })
  }
  send(file)
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  if (!host) return false
  const url = new URL(req.url ?? '/', 'http://corral.local')
  if (!url.pathname.startsWith('/api/')) return false

  if (url.pathname === '/api/vault' && req.method === 'GET') {
    json(res, 200, { exists: host.vaultExists(), unlocked: false })
    return true
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req)
    if (loginBlocked(ip)) {
      json(res, 429, { error: 'Too many attempts. Wait a minute and try again.' })
      return true
    }
    const body = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}') as { master?: string }
    const master = typeof body.master === 'string' ? body.master : ''
    let ok = false
    if (!host.vaultExists()) ok = false
    else if (host.isUnlocked()) ok = await host.verify(master)
    else ok = await host.unlock(master)
    if (!ok) {
      noteFail(ip)
      json(res, 401, { error: 'Wrong master password.' })
      return true
    }
    fails.delete(ip)
    const token = newSession()
    json(res, 200, { ok: true }, { 'Set-Cookie': setSessionCookie(token) })
    return true
  }

  if (url.pathname === '/api/create' && req.method === 'POST') {
    if (host.vaultExists()) {
      json(res, 400, { error: 'A master password already exists.' })
      return true
    }
    const body = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}') as { master?: string }
    const master = typeof body.master === 'string' ? body.master : ''
    if (master.length < 8) {
      json(res, 400, { error: 'Use at least 8 characters.' })
      return true
    }
    await host.create(master)
    const token = newSession()
    json(res, 200, { ok: true }, { 'Set-Cookie': setSessionCookie(token) })
    return true
  }

  const session = sessionOf(req)
  if (!session) {
    json(res, 401, { error: 'App is locked' })
    return true
  }

  if (url.pathname === '/api/download' && req.method === 'GET') {
    const deviceId = url.searchParams.get('device') ?? ''
    const remotePaths = url.searchParams.getAll('path').filter(Boolean)
    const file = await host.downloadFile(deviceId, remotePaths)
    const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')
    res.writeHead(200, {
      'Content-Type': file.mime,
      'Content-Length': file.data.length,
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`
    })
    res.end(file.data)
    return true
  }

  if (url.pathname === '/api/upload' && req.method === 'POST') {
    const deviceId = url.searchParams.get('device') ?? ''
    const remoteDir = url.searchParams.get('dir') ?? ''
    const body = await readBody(req, 200 * 1024 * 1024)
    const files = parseMultipart(body, String(req.headers['content-type'] ?? ''))
    const result = await host.uploadFiles(deviceId, remoteDir, files)
    json(res, 200, result)
    return true
  }

  if (url.pathname === '/api/local-file' && req.method === 'POST') {
    const name = url.searchParams.get('name') ?? 'file'
    const body = await readBody(req, 50 * 1024 * 1024)
    const saved = await host.saveUpload(name, body)
    json(res, 200, { path: saved })
    return true
  }

  json(res, 404, { error: 'Not found' })
  return true
}

function attachSocket(sock: WsSocket, client: WebRpcClient): void {
  sockets.add(sock)
  sock.onMessage((text) => {
    void (async () => {
      let msg: { id?: number; type?: string; method?: string; args?: unknown[] }
      try {
        msg = JSON.parse(text) as typeof msg
      } catch {
        return
      }
      if (!host || typeof msg.method !== 'string') return
      const args = (decodeRpc(msg.args ?? []) as unknown[]) ?? []
      if (msg.type === 'send') {
        host.send(client, msg.method, args)
        return
      }
      if (typeof msg.id !== 'number') return
      try {
        const result = await host.dispatch(client, msg.method, args)
        sock.send(JSON.stringify({ id: msg.id, ok: true, result: encodeRpc(result) }))
      } catch (err) {
        sock.send(JSON.stringify({ id: msg.id, ok: false, error: (err as Error).message }))
      }
    })()
  })
  sock.onClose(() => {
    sockets.delete(sock)
    host?.onGone(client)
  })
}

export function broadcastWeb(channel: string, args: unknown[]): void {
  const payload = JSON.stringify({ type: 'event', channel, args: encodeRpc(args) })
  for (const sock of sockets) sock.send(payload)
}

export async function stopWebServer(): Promise<void> {
  const current = server
  server = null
  listenPort = 0
  clearWebSessions()
  if (!current) return
  await new Promise<void>((resolve) => current.close(() => resolve()))
}

export async function startWebServer(next: WebHost, port: number): Promise<void> {
  await stopWebServer()
  host = next
  lastError = ''
  const srv = http.createServer((req, res) => {
    void (async () => {
      try {
        if (await handleApi(req, res)) return
        if (next.rendererUrl) await proxyHttp(req, res, next.rendererUrl)
        else serveStatic(req, res, next.rendererDir)
      } catch (err) {
        if (!res.headersSent) json(res, 500, { error: (err as Error).message })
        else res.end()
      }
    })()
  })
  srv.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://corral.local')
    if (url.pathname === '/api/ws') {
      if (!sessionOf(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      const ws = upgradeWebSocket(req, socket, head)
      if (!ws) return
      const client: WebRpcClient = {
        id: randomBytes(8).toString('hex'),
        send: (channel, ...args) => ws.send(JSON.stringify({ type: 'event', channel, args: encodeRpc(args) }))
      }
      attachSocket(ws, client)
      return
    }
    if (next.rendererUrl) {
      const target = new URL(next.rendererUrl)
      const up = http.request({
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: 'GET',
        headers: { ...req.headers, host: target.host }
      })
      up.on('upgrade', (_pres, psocket, phead) => {
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
            Object.entries(_pres.headers)
              .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
              .join('\r\n') +
            '\r\n\r\n'
        )
        if (phead.length) socket.write(phead)
        psocket.pipe(socket)
        socket.pipe(psocket)
      })
      up.on('error', () => socket.destroy())
      up.end()
      return
    }
    socket.destroy()
  })

  await new Promise<void>((resolve, reject) => {
    srv.once('error', (err: NodeJS.ErrnoException) => {
      lastError = err.code === 'EADDRINUSE' ? `Port ${port} is in use by another program.` : err.message
      reject(new Error(lastError))
    })
    srv.listen(port, '0.0.0.0', () => resolve())
  })
  server = srv
  listenPort = port
}

export function applyWebServer(enabled: boolean, port: number, next: WebHost): Promise<void> {
  if (!enabled) {
    lastError = ''
    return stopWebServer()
  }
  if (server && listenPort === port) {
    host = next
    return Promise.resolve()
  }
  return startWebServer(next, port)
}
