import fs from 'node:fs'
import path from 'node:path'
import { normalizeActions, withoutDangling } from '../shared/actionTree'
import { CHECKS_FORMAT, normalizeChecks, normalizePrograms } from '../shared/checkTree'
import { normalizeFunctions, programActions } from '../shared/functionTree'
import type { Action, AppConfig, Check, CustomButton, DeviceConfig, JsFunction, Program } from '../shared/types'
import { nameFromHost } from '../shared/naming'
import { checksFilePath, configDir } from './paths'
import { getSecrets, isUnlocked, updateSecrets } from './vault'

type StoredDevice = Omit<DeviceConfig, 'password' | 'hasPassword'>

interface StoredConfig {
  pollIntervalMs: number
  verbose: boolean
  developerMode: boolean
  /** Programs, checks and actions can be viewed and edited; normal mode only uses them. Developer mode implies this. */
  expertMode: boolean
  /** Prefer faster SSH ciphers for shells and transfers (still encrypted). */
  fastSshCiphers: boolean
  webServer: boolean
  webPort: number
  defaultUsername: string
  devices: StoredDevice[]
  buttons: CustomButton[]
  checks: Check[]
  actions: Action[]
  programs: Program[]
  functions: JsFunction[]
}

const DEFAULT_BUTTONS: CustomButton[] = [
  { id: 'tegrastats', label: 'tegrastats (5s)', command: 'timeout 5 tegrastats', target: 'exec' },
  { id: 'disk', label: 'Disk usage', command: 'df -h', target: 'exec' },
  { id: 'jtop', label: 'Open jtop', command: 'jtop', target: 'terminal' },
  { id: 'reboot', label: 'Reboot', command: 'reboot', target: 'exec', sudo: true, confirm: true }
]

const DEFAULT_CONFIG: StoredConfig = {
  pollIntervalMs: 3000,
  verbose: false,
  developerMode: false,
  expertMode: false,
  fastSshCiphers: true,
  webServer: false,
  webPort: 8787,
  defaultUsername: 'nvidia',
  devices: [],
  buttons: DEFAULT_BUTTONS,
  checks: [],
  actions: [],
  programs: [],
  functions: []
}

/**
 * Drops links to deleted checks and actions. A device's program id is kept even if that program is missing (for
 * example when the checks file is not next to this copy of the exe), so assignments come back once the file is there.
 */
function consistent(config: StoredConfig): StoredConfig {
  const actions = withoutDangling(config.actions, config.checks, config.functions)
  const runnable = programActions({ actions, functions: config.functions })
  const known = new Set(runnable.map((a) => a.id))
  return {
    ...config,
    devices: config.devices.map((d) => ({ ...d, name: nameFromHost(d.host) })),
    checks: config.checks.map((c) =>
      c.fixActionId && !known.has(c.fixActionId) ? { ...c, fixActionId: undefined } : c
    ),
    actions,
    programs: normalizePrograms(config.programs, config.checks, runnable)
  }
}

function configPath(): string {
  return path.join(configDir(), 'config.json')
}

/** A corrupt file throws on purpose: silently replacing it would wipe the user's settings. */
function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>
  } catch (err) {
    throw new Error(`${file} is not valid JSON:\n\n${(err as Error).message}`)
  }
}

function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, content, 'utf-8')
  fs.renameSync(tmp, file)
}

let stored: StoredConfig = DEFAULT_CONFIG
let writtenCatalog = ''

export function loadConfig(): void {
  const hasConfig = fs.existsSync(configPath())
  const raw = (hasConfig ? readJson(configPath()) : {}) as Partial<StoredConfig>
  const hasCatalog = fs.existsSync(checksFilePath())
  // Older versions kept checks and programs inside config.json; they move to the checks file on first start.
  const catalog = hasCatalog ? readJson(checksFilePath()) : { checks: raw.checks, programs: raw.programs }
  const checks = normalizeChecks(Array.isArray(catalog.checks) ? catalog.checks : [], (msg) =>
    console.error('Skipping invalid check:', msg)
  )
  const actions = normalizeActions((catalog as { actions?: unknown }).actions, (msg) =>
    console.error('Skipping invalid action:', msg)
  )
  const functions = normalizeFunctions((catalog as { functions?: unknown }).functions, (msg) =>
    console.error('Skipping invalid function:', msg)
  )
  stored = consistent({
    pollIntervalMs: raw.pollIntervalMs ?? DEFAULT_CONFIG.pollIntervalMs,
    verbose: raw.verbose === true,
    developerMode: raw.developerMode === true,
    // Settings saved before the mode existed were made by someone who edits programs: keep that.
    // Developer mode includes expert mode.
    expertMode: (hasConfig ? raw.expertMode !== false : DEFAULT_CONFIG.expertMode) || raw.developerMode === true,
    // Missing in older config.json → on (faster AES-GCM / ChaCha20).
    fastSshCiphers: raw.fastSshCiphers !== false,
    webServer: raw.webServer === true,
    webPort: Math.min(65535, Math.max(1, Math.round(Number(raw.webPort) || DEFAULT_CONFIG.webPort))),
    defaultUsername: raw.defaultUsername ?? DEFAULT_CONFIG.defaultUsername,
    devices: raw.devices ?? [],
    buttons: raw.buttons ?? DEFAULT_BUTTONS,
    checks,
    actions,
    functions,
    programs: (catalog.programs as Program[] | undefined) ?? []
  })
  if (hasCatalog) writtenCatalog = catalogJson()
  const migrate = !hasCatalog && (checks.length > 0 || stored.programs.length > 0)
  if (!hasConfig || migrate) {
    try {
      writeStored()
    } catch (err) {
      console.error('Could not write settings:', (err as Error).message)
    }
  }
}

function catalogJson(): string {
  const file = {
    format: CHECKS_FORMAT,
    version: 2,
    programs: stored.programs,
    checks: stored.checks,
    actions: stored.actions,
    functions: stored.functions
  }
  return JSON.stringify(file, null, 2)
}

/** The checks file is written first, so a failure there never leaves config.json without the checks. */
function writeStored(): void {
  const catalog = catalogJson()
  if (catalog !== writtenCatalog) {
    writeAtomic(checksFilePath(), catalog)
    writtenCatalog = catalog
  }
  const { checks: _checks, actions: _actions, programs: _programs, functions: _functions, ...settings } = stored
  writeAtomic(configPath(), JSON.stringify(settings, null, 2))
}

export function getPublicConfig(): AppConfig {
  const secrets = isUnlocked() ? getSecrets() : undefined
  return {
    pollIntervalMs: stored.pollIntervalMs,
    verbose: stored.verbose,
    developerMode: stored.developerMode,
    expertMode: stored.expertMode,
    fastSshCiphers: stored.fastSshCiphers,
    webServer: stored.webServer,
    webPort: stored.webPort,
    defaultUsername: stored.defaultUsername,
    hasDefaultPassword: !!secrets?.defaultPassword,
    buttons: stored.buttons,
    checks: stored.checks,
    actions: stored.actions,
    programs: stored.programs,
    functions: stored.functions,
    devices: stored.devices.map((d) => ({ ...d, hasPassword: !!secrets?.devices[d.id] }))
  }
}

/** Writes checks and programs to the checks file, other settings to config.json, passwords to the encrypted vault. */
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

  const previous = stored
  stored = consistent({
    pollIntervalMs: Math.max(1000, Math.round(next.pollIntervalMs) || DEFAULT_CONFIG.pollIntervalMs),
    verbose: next.verbose === true,
    developerMode: next.developerMode === true,
    expertMode: next.expertMode === true || next.developerMode === true,
    fastSshCiphers: next.fastSshCiphers !== false,
    webServer: next.webServer === true,
    webPort: Math.min(65535, Math.max(1, Math.round(Number(next.webPort) || DEFAULT_CONFIG.webPort))),
    defaultUsername: next.defaultUsername.trim(),
    buttons: next.buttons,
    checks: normalizeChecks(next.checks, (msg) => {
      throw new Error(msg)
    }),
    actions: normalizeActions(next.actions, (msg) => {
      throw new Error(msg)
    }),
    functions: normalizeFunctions(next.functions, (msg) => {
      throw new Error(msg)
    }),
    programs: next.programs,
    devices: next.devices.map(({ password: _password, hasPassword: _hasPassword, ...d }) => d)
  })
  try {
    writeStored()
  } catch (err) {
    stored = previous
    throw new Error(`Could not save: ${(err as Error).message}`)
  }
  return getPublicConfig()
}

export function getDevicePassword(device: DeviceConfig): string | undefined {
  if (!isUnlocked()) return undefined
  const secrets = getSecrets()
  if (device.auth === 'default') return secrets.defaultPassword
  if (device.auth === 'custom') return secrets.devices[device.id]
  return undefined
}
