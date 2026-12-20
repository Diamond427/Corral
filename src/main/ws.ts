import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_MESSAGE = 80 * 1024 * 1024

export interface WsSocket {
  send(text: string): void
  close(): void
  onMessage(cb: (text: string) => void): void
  onClose(cb: () => void): void
}

export function acceptKey(key: string): string {
  return createHash('sha1').update(key + GUID).digest('base64')
}

/** Completes a WebSocket handshake and returns a text-frame socket. */
export function upgradeWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): WsSocket | null {
  const key = req.headers['sec-websocket-key']
  if (typeof key !== 'string' || req.headers.upgrade?.toLowerCase() !== 'websocket') {
    socket.destroy()
    return null
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
      '\r\n'
  )
  if (head.length) socket.unshift(head)

  let buf = Buffer.alloc(0)
  let closed = false
  const messageCbs: ((text: string) => void)[] = []
  const closeCbs: (() => void)[] = []
  const fragments: Buffer[] = []
  let fragmentOp = 0

  const finish = (): void => {
    if (closed) return
    closed = true
    for (const cb of closeCbs) cb()
  }

  const sendFrame = (opcode: number, payload: Buffer): void => {
    if (closed || socket.destroyed) return
    const len = payload.length
    let header: Buffer
    if (len < 126) {
      header = Buffer.alloc(2)
      header[1] = len
    } else if (len < 65536) {
      header = Buffer.alloc(4)
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    header[0] = 0x80 | opcode
    socket.write(Buffer.concat([header, payload]))
  }

  const handleFrame = (opcode: number, fin: boolean, payload: Buffer): void => {
    if (opcode === 0x8) {
      sendFrame(0x8, payload.subarray(0, 2))
      socket.end()
      finish()
      return
    }
    if (opcode === 0x9) {
      sendFrame(0xa, payload)
      return
    }
    if (opcode === 0xa) return
    if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
      if (opcode !== 0x0) {
        fragments.length = 0
        fragmentOp = opcode
      }
      fragments.push(payload)
      const size = fragments.reduce((n, p) => n + p.length, 0)
      if (size > MAX_MESSAGE) {
        socket.destroy()
        finish()
        return
      }
      if (!fin) return
      const data = Buffer.concat(fragments)
      fragments.length = 0
      if (fragmentOp === 0x1) {
        const text = data.toString('utf8')
        for (const cb of messageCbs) cb(text)
      }
    }
  }

  const pump = (): void => {
    while (buf.length >= 2) {
      const b0 = buf[0]
      const b1 = buf[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let len = b1 & 0x7f
      let offset = 2
      if (len === 126) {
        if (buf.length < 4) return
        len = buf.readUInt16BE(2)
        offset = 4
      } else if (len === 127) {
        if (buf.length < 10) return
        const big = buf.readBigUInt64BE(2)
        if (big > BigInt(MAX_MESSAGE)) {
          socket.destroy()
          finish()
          return
        }
        len = Number(big)
        offset = 10
      }
      const maskLen = masked ? 4 : 0
      if (buf.length < offset + maskLen + len) return
      let payload = buf.subarray(offset + maskLen, offset + maskLen + len)
      if (masked) {
        const mask = buf.subarray(offset, offset + 4)
        const copy = Buffer.alloc(len)
        for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i % 4]
        payload = copy
      }
      buf = buf.subarray(offset + maskLen + len)
      handleFrame(opcode, fin, payload)
      if (closed) return
    }
  }

  socket.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    pump()
  })
  socket.on('close', finish)
  socket.on('error', finish)

  return {
    send(text) {
      sendFrame(0x1, Buffer.from(text, 'utf8'))
    },
    close() {
      if (closed) return
      sendFrame(0x8, Buffer.alloc(0))
      socket.end()
      finish()
    },
    onMessage(cb) {
      messageCbs.push(cb)
    },
    onClose(cb) {
      closeCbs.push(cb)
    }
  }
}
