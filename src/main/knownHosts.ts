import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './paths'

let hosts: Record<string, string> | null = null

function filePath(): string {
  return path.join(configDir(), 'known_hosts.json')
}

function load(): Record<string, string> {
  if (!hosts) {
    try {
      hosts = JSON.parse(fs.readFileSync(filePath(), 'utf-8')) as Record<string, string>
    } catch {
      hosts = {}
    }
  }
  return hosts
}

function persist(): void {
  fs.writeFileSync(filePath(), JSON.stringify(load(), null, 2), 'utf-8')
}

/** Trust-on-first-use: remember the first fingerprint seen, reject any later change. */
export function verifyHostKey(hostPort: string, fingerprint: string): boolean {
  const known = load()
  const existing = known[hostPort]
  if (!existing) {
    known[hostPort] = fingerprint
    persist()
    return true
  }
  return existing === fingerprint
}

export function forgetHostKey(hostPort: string): void {
  delete load()[hostPort]
  persist()
}
