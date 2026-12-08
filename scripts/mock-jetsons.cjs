// Fake Jetson SSH servers for testing the app without hardware.
// Usage: node scripts/mock-jetsons.cjs [count=5] [basePort=2201] [password=nvidia] [spread]
// Accepts any username with that password (password or keyboard-interactive), or any public key.
// "spread" puts mock N on 127.0.0.N:basePort instead of 127.0.0.1:basePort+N-1, so each gets its own device name.
// The app's developer mode imports startMocks from here (see src/main/index.ts).
const { Server, utils } = require('ssh2')

const SUDO = /^sudo -S -k -p '' (?:env JM_HOME="\$HOME" )?sh -c '(.*)'$/s
const MODELS = [
  'NVIDIA Jetson Orin Nano Developer Kit',
  'NVIDIA Jetson AGX Orin Developer Kit',
  'NVIDIA Jetson Xavier NX Developer Kit',
  'NVIDIA Jetson Nano Developer Kit'
]

function statusOutput(i, state) {
  state.user += 50 + Math.random() * 300
  state.idle += 100 + Math.random() * 300
  const memTotal = 7_800_000
  const memAvail = Math.round(memTotal * (0.3 + Math.random() * 0.5))
  return [
    '@@HOST', `mock-jetson-${String(i + 1).padStart(2, '0')}`,
    '@@MODEL', MODELS[i % MODELS.length],
    '@@L4T', '# R36 (release), REVISION: 4.3, GCID: 38968081, BOARD: generic, EABI: aarch64',
    '@@UPTIME', `${Math.round((Date.now() - state.boot) / 1000 + 3600 * (i + 1))}.00 0.00`,
    '@@LOAD', `${(Math.random() * 4).toFixed(2)} 1.00 0.80 1/300 1234`,
    '@@CPU', `cpu  ${Math.round(state.user)} 0 ${Math.round(state.user / 4)} ${Math.round(state.idle)} 10 0 5 0 0 0`,
    '@@MEM', `MemTotal:       ${memTotal} kB`, `MemAvailable:   ${memAvail} kB`,
    '@@DISK', `/dev/mmcblk0p1 60000000 ${30000000 + i * 1000000} 20000000 ${55 + i}% /`,
    '@@GPU', String(Math.round(Math.random() * 1000)),
    '@@TEMP', `cpu-thermal ${Math.round(45000 + Math.random() * 20000)}`, `gpu-thermal ${Math.round(44000 + Math.random() * 20000)}`, 'PMIC-Die 100000'
  ].join('\n') + '\n'
}

// A directory of 12 files around 50 MiB; mock #2 has one truncated file.
function fakeSizes(i) {
  return Array.from({ length: 12 }, (_, n) => ({ name: `part${n}.bin`, size: i === 1 && n === 4 ? 1000 : 52_428_800 + n * 4096 }))
}

// Mimics the size command: "F<TAB>bytes" for a path with an extension, else a directory summary.
function sizeOutput(cmd, target, i) {
  if (/\.[^/]+$/.test(target)) return `F\t${i === 1 ? 1000 : 52_428_800}\n`
  const op = cmd.match(/-v op=(\w+)/)[1]
  const t = Number(cmd.match(/-v t=(-?\d+)/)[1])
  const files = fakeSizes(i)
  const fails = (s) => (op === 'eq' ? s !== t : op === 'gte' ? s < t : s > t)
  const lo = files.reduce((a, b) => (b.size < a.size ? b : a))
  const hi = files.reduce((a, b) => (b.size > a.size ? b : a))
  return ['D', files.length, files.filter((f) => fails(f.size)).length, lo.size, hi.size, lo.name, hi.name].join('\t') + '\n'
}

// Fakes the check commands: mock #3 has a modified file, mock #2 is missing files, paths containing "missing" don't exist.
function respond(cmd, i) {
  const target = cmd.match(/^[pd]='([^']*)'/)?.[1]
  if (target !== undefined && target.includes('missing')) return '@@MISSING\n'
  if (cmd.includes('stat -c %s') && target !== undefined) return sizeOutput(cmd, target, i)
  if (/sha256sum|md5sum|cksum/.test(cmd) && target !== undefined) {
    const algo = cmd.includes('md5sum') ? 'md5' : 'sha256'
    const hash = require('crypto').createHash(algo).update(target + (i === 2 ? '-modified' : '')).digest('hex')
    if (cmd.includes('cksum')) return `${parseInt(hash.slice(0, 8), 16)}\n`
    return hash + '\n'
  }
  if (cmd.includes('-printf .') && target !== undefined) return `${i === 1 ? 9 : 12}\n`
  if (cmd.includes('@@HOST')) return null
  return `mock-jetson-${i + 1}: ran "${cmd}"\n`
}

// The commands behind a function's device.readFile / writeFile / exists, on the SFTP sandbox below.
function fileCommand(cmd, i) {
  const path = require('path')
  const fs = require('fs')
  const unquote = (s) => s.replace(/^'|'$/g, '').replace(/'\\''/g, "'")
  const remote = (arg) => {
    const home = arg.match(/^"\$\{JM_HOME:-\$HOME\}"(?:\/(.*))?$/)
    return home ? path.posix.join('/home/nvidia', unquote(home[1] ?? '')) : path.posix.resolve('/home/nvidia', unquote(arg))
  }
  const toLocal = (arg) => path.join(sandbox(i), ...remote(arg).split('/').filter(Boolean))
  let m = cmd.match(/^cat -- (.+)$/s)
  if (m) {
    const file = toLocal(m[1])
    return fs.existsSync(file) && fs.statSync(file).isFile()
      ? { out: fs.readFileSync(file, 'utf-8'), code: 0 }
      : { err: `cat: ${remote(m[1])}: No such file or directory\n`, code: 1 }
  }
  m = cmd.match(/^test -e (.+)$/s)
  if (m) return { out: '', code: fs.existsSync(toLocal(m[1])) ? 0 : 1 }
  m = cmd.match(/^printf %s '([A-Za-z0-9+/=]*)' \| base64 -d > (.+)$/s)
  if (m) {
    const file = toLocal(m[2])
    if (!fs.existsSync(path.dirname(file))) return { err: `sh: can't create ${remote(m[2])}: Directory nonexistent\n`, code: 2 }
    fs.writeFileSync(file, Buffer.from(m[1], 'base64'))
    return { out: '', code: 0 }
  }
  return null
}

// SFTP sandboxed in %TEMP%\mock-jetson-N; "/" maps there and relative paths resolve to /home/nvidia.
/** The mock's file system root; a new one gets sample files, an existing one is left as the user changed it. */
function sandbox(i) {
  const fs = require('fs')
  const path = require('path')
  const root = path.join(require('os').tmpdir(), `mock-jetson-${i + 1}`)
  const home = path.join(root, 'home', 'nvidia')
  if (fs.existsSync(home)) return root
  const samples = {
    '.bashrc': '# ~/.bashrc\nexport PATH=$PATH:/usr/local/cuda/bin\n',
    'README.txt': `Mock Jetson #${i + 1}\n`,
    'models/detector.bin': Buffer.alloc(2048, i + 1),
    'models/classifier.bin': Buffer.alloc(1024, i + 2),
    'logs/app.log': 'started\nrunning\n',
    'config.json': JSON.stringify({ model: 'detector.bin', fps: 30, cameras: ['cam0', 'cam1'] }, null, 2) + '\n',
    'pictures/dot.png': Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    )
  }
  for (const [rel, content] of Object.entries(samples)) {
    const file = path.join(home, ...rel.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return root
}

function handleSftp(sftp, i) {
  const fs = require('fs')
  const path = require('path')
  const { STATUS_CODE, flagsToString } = utils.sftp
  const root = sandbox(i)
  const abs = (p) => path.posix.resolve('/home/nvidia', p)
  const local = (p) => path.join(root, ...abs(p).split('/').filter(Boolean))
  const handles = new Map()
  let next = 0
  const attrsOf = (st) => ({
    mode: st.isDirectory() ? 0o40755 : 0o100644,
    uid: 1000,
    gid: 1000,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000)
  })
  const guard = (reqid, fn) => {
    try {
      fn()
    } catch (err) {
      sftp.status(reqid, err.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE, err.message)
    }
  }
  const handle = (value) => {
    const h = Buffer.alloc(4)
    h.writeUInt32BE(next++)
    handles.set(h.toString('hex'), value)
    return h
  }
  const get = (h) => handles.get(h.toString('hex'))
  sftp
    .on('REALPATH', (reqid, p) => sftp.name(reqid, [{ filename: abs(p), longname: abs(p), attrs: {} }]))
    .on('STAT', (reqid, p) => guard(reqid, () => sftp.attrs(reqid, attrsOf(fs.statSync(local(p))))))
    .on('LSTAT', (reqid, p) => guard(reqid, () => sftp.attrs(reqid, attrsOf(fs.statSync(local(p))))))
    .on('FSTAT', (reqid, h) => guard(reqid, () => sftp.attrs(reqid, attrsOf(fs.fstatSync(get(h).fd)))))
    .on('OPEN', (reqid, p, flags) =>
      guard(reqid, () => sftp.handle(reqid, handle({ fd: fs.openSync(local(p), flagsToString(flags)) })))
    )
    .on('READ', (reqid, h, offset, length) =>
      guard(reqid, () => {
        const buf = Buffer.alloc(length)
        const n = fs.readSync(get(h).fd, buf, 0, length, offset)
        if (n === 0) sftp.status(reqid, STATUS_CODE.EOF)
        else sftp.data(reqid, buf.subarray(0, n))
      })
    )
    .on('WRITE', (reqid, h, offset, data) =>
      guard(reqid, () => {
        fs.writeSync(get(h).fd, data, 0, data.length, offset)
        sftp.status(reqid, STATUS_CODE.OK)
      })
    )
    .on('OPENDIR', (reqid, p) =>
      guard(reqid, () => {
        const names = fs.readdirSync(local(p)).map((name) => {
          const attrs = attrsOf(fs.statSync(path.join(local(p), name)))
          return { filename: name, longname: name, attrs }
        })
        sftp.handle(reqid, handle({ names }))
      })
    )
    .on('READDIR', (reqid, h) => {
      const dir = get(h)
      if (!dir || !dir.names) return sftp.status(reqid, STATUS_CODE.FAILURE)
      if (dir.sent) return sftp.status(reqid, STATUS_CODE.EOF)
      dir.sent = true
      sftp.name(reqid, dir.names)
    })
    .on('MKDIR', (reqid, p) =>
      guard(reqid, () => {
        fs.mkdirSync(local(p))
        sftp.status(reqid, STATUS_CODE.OK)
      })
    )
    .on('CLOSE', (reqid, h) => {
      const value = get(h)
      if (value?.fd !== undefined) fs.closeSync(value.fd)
      handles.delete(h.toString('hex'))
      sftp.status(reqid, STATUS_CODE.OK)
    })
    .on('RENAME', (reqid, from, to) =>
      guard(reqid, () => {
        fs.renameSync(local(from), local(to))
        sftp.status(reqid, STATUS_CODE.OK)
      })
    )
    .on('REMOVE', (reqid, p) =>
      guard(reqid, () => {
        fs.unlinkSync(local(p))
        sftp.status(reqid, STATUS_CODE.OK)
      })
    )
    .on('RMDIR', (reqid, p) =>
      guard(reqid, () => {
        fs.rmdirSync(local(p))
        sftp.status(reqid, STATUS_CODE.OK)
      })
    )
    .on('SETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK))
    .on('FSETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK))
}

function handleShell(stream, i) {
  const prompt = `\x1b[32mnvidia@mock-jetson-${String(i + 1).padStart(2, '0')}\x1b[0m:\x1b[34m~\x1b[0m$ `
  let line = ''
  stream.write(`Welcome to mock Jetson #${i + 1} (Ubuntu 22.04)\r\n\r\n${prompt}`)
  stream.on('data', (buf) => {
    for (const ch of buf.toString()) {
      if (ch === '\r') {
        const cmd = line.trim()
        line = ''
        stream.write('\r\n')
        if (cmd === 'exit') return stream.exit(0), stream.end()
        if (cmd) stream.write(`mock: would run "${cmd}"\r\n`)
        stream.write(prompt)
      } else if (ch === '\x7f') {
        if (line) (line = line.slice(0, -1)), stream.write('\b \b')
      } else if (ch === '\x03') {
        line = ''
        stream.write(`^C\r\n${prompt}`)
      } else if (ch >= ' ') {
        line += ch
        stream.write(ch)
      }
    }
  })
}

function createServer(i, password, hostKey, log, clients) {
  const state = { user: 1000, idle: 5000, boot: Date.now() }
  return new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client
      .on('authentication', (ctx) => {
        if (ctx.method !== 'none') log(`mock jetson ${i + 1}: login attempt (${ctx.method})`)
        if (ctx.method === 'publickey') return ctx.accept()
        if (ctx.method === 'password') return ctx.password === password ? ctx.accept() : ctx.reject()
        if (ctx.method === 'keyboard-interactive') {
          return ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) =>
            answers[0] === password ? ctx.accept() : ctx.reject()
          )
        }
        ctx.reject(['password', 'keyboard-interactive', 'publickey'])
      })
      .on('ready', () => {
        client.on('session', (accept) => {
          const session = accept()
          session.on('pty', (accept) => accept && accept())
          session.on('window-change', (accept) => accept && accept())
          session.on('shell', (accept) => handleShell(accept(), i))
          session.on('sftp', (accept) => handleSftp(accept(), i))
          session.on('exec', (accept, _reject, info) => {
            const stream = accept()
            const sudo = info.command.match(SUDO)
            if (sudo) {
              stream.once('data', (buf) => {
                const ok = buf.toString().replace(/\n$/, '') === password
                const inner = sudo[1].replace(/'\\''/g, "'")
                const file = ok ? fileCommand(inner, i) : null
                const out = respond(inner, i)
                if (file) {
                  stream.write(file.out ?? '')
                  if (file.err) stream.stderr.write(file.err)
                } else if (ok) stream.write(out && out.startsWith('mock-') ? `mock-jetson-${i + 1}: ran as root "${inner}"\n` : out ?? '')
                else stream.stderr.write('Sorry, try again.\nsudo: 1 incorrect password attempt\n')
                stream.exit(file ? file.code : ok ? 0 : 1)
                stream.end()
              })
              return
            }
            if (info.command.includes('mock-fail')) {
              stream.stderr.write(`mock-jetson-${i + 1}: "${info.command}" failed\n`)
              stream.exit(1)
              return stream.end()
            }
            const file = fileCommand(info.command, i)
            if (file) {
              stream.write(file.out ?? '')
              if (file.err) stream.stderr.write(file.err)
              stream.exit(file.code)
              return stream.end()
            }
            stream.write(respond(info.command, i) ?? statusOutput(i, state))
            stream.exit(0)
            stream.end()
          })
        })
      })
      .on('error', () => {})
  })
}

/**
 * Starts `count` mock Jetsons. Resolves once all listen, with their addresses and a close function;
 * rejects (closing the ones that started) if any address is taken.
 */
async function startMocks({ count = 5, basePort = 2201, password = 'nvidia', spread = false, log = console.log } = {}) {
  const hostKey = utils.generateKeyPairSync('ed25519').private
  const servers = []
  // A listening server only finishes closing once its connections end.
  const clients = new Set()
  const close = async () => {
    const closed = Promise.all(servers.map((s) => new Promise((resolve) => s.close(() => resolve()))))
    for (const c of clients) c.end()
    await closed
  }
  const hosts = []
  try {
    for (let i = 0; i < count; i++) {
      const server = createServer(i, password, hostKey, log, clients)
      const [host, port] = spread ? [`127.0.0.${i + 1}`, basePort] : ['127.0.0.1', basePort + i]
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      servers.push(server)
      hosts.push({ host, port })
      log(`mock jetson ${i + 1} on ${host}:${port}`)
    }
  } catch (err) {
    await close()
    throw err
  }
  return { hosts, close }
}

module.exports = { startMocks }

if (require.main === module) {
  startMocks({
    count: Number(process.argv[2] ?? 5),
    basePort: Number(process.argv[3] ?? 2201),
    password: process.argv[4] ?? 'nvidia',
    spread: process.argv[5] === 'spread'
  }).catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
