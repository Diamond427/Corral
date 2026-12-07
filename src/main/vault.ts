import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { configDir } from './paths'

const scrypt = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions
) => Promise<Buffer>

const KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

interface Encrypted {
  iv: string
  tag: string
  data: string
}

interface VaultFile {
  version: 1
  kdf: 'scrypt'
  salt: string
  N: number
  r: number
  p: number
  secrets: Encrypted
}

export interface Secrets {
  defaultPassword?: string
  devices: Record<string, string>
}

let key: Buffer | null = null
let salt: Buffer | null = null
let secrets: Secrets | null = null

function vaultPath(): string {
  return path.join(configDir(), 'vault.json')
}

function readFile(): VaultFile | null {
  try {
    return JSON.parse(fs.readFileSync(vaultPath(), 'utf-8')) as VaultFile
  } catch {
    return null
  }
}

function deriveKey(master: string, s: Buffer, params = KDF): Promise<Buffer> {
  return scrypt(master.normalize('NFKC'), s, 32, { ...KDF, N: params.N, r: params.r, p: params.p })
}

function encrypt(k: Buffer, value: Secrets): Encrypted {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', k, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf-8'), cipher.final()])
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

/** Throws if the key is wrong: the GCM auth tag check fails. */
function decrypt(k: Buffer, enc: Encrypted): Secrets {
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(enc.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(enc.tag, 'base64'))
  const plain = Buffer.concat([decipher.update(Buffer.from(enc.data, 'base64')), decipher.final()])
  return JSON.parse(plain.toString('utf-8')) as Secrets
}

function persist(): void {
  if (!key || !salt || !secrets) throw new Error('Vault is locked')
  const file: VaultFile = {
    version: 1,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    N: KDF.N,
    r: KDF.r,
    p: KDF.p,
    secrets: encrypt(key, secrets)
  }
  fs.mkdirSync(configDir(), { recursive: true })
  const tmp = vaultPath() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf-8')
  fs.renameSync(tmp, vaultPath())
}

export function vaultExists(): boolean {
  return readFile() !== null
}

export function isUnlocked(): boolean {
  return secrets !== null
}

export async function createVault(master: string): Promise<void> {
  if (vaultExists()) throw new Error('A vault already exists')
  validateMaster(master)
  salt = crypto.randomBytes(16)
  key = await deriveKey(master, salt)
  secrets = { devices: {} }
  persist()
}

export async function unlockVault(master: string): Promise<boolean> {
  const file = readFile()
  if (!file) throw new Error('No vault exists')
  const s = Buffer.from(file.salt, 'base64')
  const k = await deriveKey(master, s, { ...KDF, N: file.N, r: file.r, p: file.p })
  try {
    secrets = decrypt(k, file.secrets)
  } catch {
    return false
  }
  key = k
  salt = s
  return true
}

/** True if `master` opens the vault file; the unlocked state is left as it is. */
export async function verifyMaster(master: string): Promise<boolean> {
  const file = readFile()
  if (!file) return false
  const k = await deriveKey(master, Buffer.from(file.salt, 'base64'), { ...KDF, N: file.N, r: file.r, p: file.p })
  try {
    decrypt(k, file.secrets)
    return true
  } catch {
    return false
  } finally {
    k.fill(0)
  }
}

export function lockVault(): void {
  key?.fill(0)
  key = null
  salt = null
  secrets = null
}

export async function changeMaster(current: string, next: string): Promise<boolean> {
  validateMaster(next)
  const held = secrets
  if (!(await unlockVault(current))) return false
  salt = crypto.randomBytes(16)
  key = await deriveKey(next, salt)
  secrets = held ?? secrets
  persist()
  return true
}

/** Deletes the vault and every stored password. Used when the master password is forgotten. */
export function resetVault(): void {
  lockVault()
  fs.rmSync(vaultPath(), { force: true })
}

export function getSecrets(): Secrets {
  if (!secrets) throw new Error('Vault is locked')
  return secrets
}

export function updateSecrets(mutate: (s: Secrets) => void): void {
  mutate(getSecrets())
  persist()
}

function validateMaster(master: string): void {
  if (master.length < 8) throw new Error('Master password must be at least 8 characters')
}
