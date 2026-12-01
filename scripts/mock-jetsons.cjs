// Fake Jetson SSH servers for testing the app without hardware.
// Usage: node scripts/mock-jetsons.cjs [count=5] [basePort=2201] [password=nvidia]
// Accepts any username with that password (password or keyboard-interactive), or any public key.
const { Server, utils } = require('ssh2')

const count = Number(process.argv[2] ?? 5)
const basePort = Number(process.argv[3] ?? 2201)
const password = process.argv[4] ?? 'nvidia'
const SUDO = /^sudo -S -k -p '' sh -c '(.*)'$/s
const hostKey = utils.generateKeyPairSync('ed25519').private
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

// Fakes the check commands: mock #3 has a modified file, mock #2 is missing files, paths containing "missing" don't exist.
function respond(cmd, i) {
  const target = cmd.match(/^[pd]='([^']*)'/)?.[1]
  if (target !== undefined && target.includes('missing')) return '@@MISSING\n'
  if (/sha256sum|md5sum|cksum/.test(cmd) && target !== undefined) {
    const algo = cmd.includes('md5sum') ? 'md5' : 'sha256'
    const hash = require('crypto').createHash(algo).update(target + (i === 2 ? '-modified' : '')).digest('hex')
    // cksum prints "CRC BYTES"; fake both from the hash.
    if (cmd.includes('cksum')) return `${parseInt(hash.slice(0, 8), 16)} ${parseInt(hash.slice(8, 12), 16)}\n`
    return hash + '\n'
  }
  if (cmd.includes('-printf .') && target !== undefined) return `${i === 1 ? 9 : 12}\n`
  if (cmd.includes('@@HOST')) return null
  return `mock-jetson-${i + 1}: ran "${cmd}"\n`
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

for (let i = 0; i < count; i++) {
  const state = { user: 1000, idle: 5000, boot: Date.now() }
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client
      .on('authentication', (ctx) => {
        if (ctx.method !== 'none') console.log(`mock jetson ${i + 1}: login attempt (${ctx.method})`)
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
          session.on('exec', (accept, _reject, info) => {
            const stream = accept()
            const sudo = info.command.match(SUDO)
            if (sudo) {
              stream.once('data', (buf) => {
                const ok = buf.toString().replace(/\n$/, '') === password
                const inner = sudo[1].replace(/'\\''/g, "'")
                const out = respond(inner, i)
                if (ok) stream.write(out && out.startsWith('mock-') ? `mock-jetson-${i + 1}: ran as root "${inner}"\n` : out ?? '')
                else stream.stderr.write('Sorry, try again.\nsudo: 1 incorrect password attempt\n')
                stream.exit(ok ? 0 : 1)
                stream.end()
              })
              return
            }
            stream.write(respond(info.command, i) ?? statusOutput(i, state))
            stream.exit(0)
            stream.end()
          })
        })
      })
      .on('error', () => {})
  })
  server.listen(basePort + i, '127.0.0.1', () => console.log(`mock jetson ${i + 1} on 127.0.0.1:${basePort + i}`))
}
