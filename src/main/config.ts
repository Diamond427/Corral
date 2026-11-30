import fs from 'node:fs'
import path from 'node:path'
import { normalizeChecks, normalizePrograms } from '../shared/checkTree'
import type { AppConfig, Check, CustomButton, DeviceConfig, Program } from '../shared/types'
import { configDir } from './paths'
import { getSecrets, isUnlocked, updateSecrets } from './vault'

type StoredDevice = Omit<DeviceConfig, 'password' | 'hasPassword'>

interface StoredConfig {
  pollIntervalMs: number
  defaultUsername: string
  devices: StoredDevice[]
  buttons: CustomButton[]
  checks: Check[]
  programs: Program[]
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
  checks: [],
  programs: []
}

/** Drops links to deleted checks and programs. */
function consistent(config: StoredConfig): StoredConfig {
  const programs = normalizePrograms(config.programs, config.checks)
  const programIds = new Set(programs.map((p) => p.id))
  const devices = config.devices.map((d) =>
    d.programId && !programIds.has(d.programId) ? { ...d, programId: undefined } : d
  )
  return { ...config, programs, devices }
}

function configPath(): string {
  return path.join(configDir(), 'config.json')
}

let stored: StoredConfig = DEFAULT_CONFIG

export function loadConfig(): void {
  if (!fs.existsSync(configPath())) {
    stored = structuredClone(DEFAULT_CONFIG)
    writeStored()
    return
  }
  // A corrupt file throws here on purpose: silently replacing it would wipe the user's devices.
  const raw = JSON.parse(fs.readFileSync(configPath(), 'utf-8')) as Partial<StoredConfig>
  const checks = normalizeChecks(Array.isArray(raw.checks) ? raw.checks : [], (msg) =>
    console.error('Skipping invalid check in config.json:', msg)
  )
  stored = consistent({
    pollIntervalMs: raw.pollIntervalMs ?? DEFAULT_CONFIG.pollIntervalMs,
    defaultUsername: raw.defaultUsername ?? DEFAULT_CONFIG.defaultUsername,
    devices: raw.devices ?? [],
    buttons: raw.buttons ?? DEFAULT_BUTTONS,
    checks,
    programs: raw.programs ?? []
  })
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
    programs: stored.programs,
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

  stored = consistent({
    pollIntervalMs: Math.max(1000, Math.round(next.pollIntervalMs) || DEFAULT_CONFIG.pollIntervalMs),
    defaultUsername: next.defaultUsername.trim(),
    buttons: next.buttons,
    checks: normalizeChecks(next.checks, (msg) => {
      throw new Error(msg)
    }),
    programs: next.programs,
    devices: next.devices.map(({ password: _password, hasPassword: _hasPassword, ...d }) => d)
  })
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
