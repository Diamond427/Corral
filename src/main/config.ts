import fs from 'node:fs'
import path from 'node:path'
import type { AppConfig, CheckDef, CustomButton, DeviceConfig } from '../shared/types'
import { configDir } from './paths'
import { getSecrets, isUnlocked, updateSecrets } from './vault'

type StoredDevice = Omit<DeviceConfig, 'password' | 'hasPassword'>

interface StoredConfig {
  pollIntervalMs: number
  defaultUsername: string
  devices: StoredDevice[]
  buttons: CustomButton[]
  checks: CheckDef[]
}

const DEFAULT_BUTTONS: CustomButton[] = [
  { id: 'tegrastats', label: 'tegrastats (5s)', command: 'timeout 5 tegrastats', target: 'exec' },
  { id: 'disk', label: 'Disk usage', command: 'df -h', target: 'exec' },
  { id: 'jtop', label: 'Open jtop', command: 'jtop', target: 'terminal' },
  { id: 'reboot', label: 'Reboot', command: 'reboot', target: 'exec', sudo: true, confirm: true }
]

const DEFAULT_CONFIG: StoredConfig = {
  pollIntervalMs: 3000,
  defaultUsername: 'nvidia',
  devices: [],
  buttons: DEFAULT_BUTTONS,
  checks: []
}

function configPath(): string {
  return path.join(configDir(), 'config.json')
}

let stored: StoredConfig = DEFAULT_CONFIG

export function loadConfig(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf-8')) as Partial<StoredConfig>
    stored = {
      pollIntervalMs: raw.pollIntervalMs ?? DEFAULT_CONFIG.pollIntervalMs,
      defaultUsername: raw.defaultUsername ?? DEFAULT_CONFIG.defaultUsername,
      devices: raw.devices ?? [],
      buttons: raw.buttons ?? DEFAULT_BUTTONS,
      checks: raw.checks ?? []
    }
  } catch {
    stored = structuredClone(DEFAULT_CONFIG)
    writeStored()
  }
}

function writeStored(): void {
  fs.mkdirSync(configDir(), { recursive: true })
  fs.writeFileSync(configPath(), JSON.stringify(stored, null, 2), 'utf-8')
}

export function getPublicConfig(): AppConfig {
  const secrets = isUnlocked() ? getSecrets() : undefined
  return {
    pollIntervalMs: stored.pollIntervalMs,
    defaultUsername: stored.defaultUsername,
    hasDefaultPassword: !!secrets?.defaultPassword,
    buttons: stored.buttons,
    checks: stored.checks,
    devices: stored.devices.map((d) => ({ ...d, hasPassword: !!secrets?.devices[d.id] }))
  }
}

/** Writes non-secret settings to config.json and passwords to the encrypted vault. */
export function saveConfig(next: AppConfig): AppConfig {
  updateSecrets((secrets) => {
    if (next.defaultPassword !== undefined) secrets.defaultPassword = next.defaultPassword || undefined
    const keep = new Set<string>()
    for (const d of next.devices) {
      if (d.auth !== 'custom') continue
      if (d.password !== undefined) secrets.devices[d.id] = d.password
      if (secrets.devices[d.id]) keep.add(d.id)
    }
    for (const id of Object.keys(secrets.devices)) if (!keep.has(id)) delete secrets.devices[id]
  })

  stored = {
    pollIntervalMs: Math.max(1000, Math.round(next.pollIntervalMs) || DEFAULT_CONFIG.pollIntervalMs),
    defaultUsername: next.defaultUsername.trim(),
    buttons: next.buttons,
    checks: next.checks,
    devices: next.devices.map(({ password: _password, hasPassword: _hasPassword, ...d }) => d)
  }
  writeStored()
  return getPublicConfig()
}

export function getDevicePassword(device: DeviceConfig): string | undefined {
  if (!isUnlocked()) return undefined
  const secrets = getSecrets()
  if (device.auth === 'default') return secrets.defaultPassword
  if (device.auth === 'custom') return secrets.devices[device.id]
  return undefined
}
