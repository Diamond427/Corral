/** JSON stand-in for binary values that IPC can carry as Uint8Array. */
export interface RpcBytes {
  __u8: string
}

const isBytes = (value: unknown): value is RpcBytes =>
  !!value && typeof value === 'object' && typeof (value as RpcBytes).__u8 === 'string' && Object.keys(value as object).length === 1

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Turns Uint8Array into a JSON-safe tree. */
export function encodeRpc(value: unknown): unknown {
  if (value instanceof Uint8Array) return { __u8: toBase64(value) } satisfies RpcBytes
  if (Array.isArray(value)) return value.map(encodeRpc)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = encodeRpc(v)
    return out
  }
  return value
}

/** Restores Uint8Array values produced by `encodeRpc`. */
export function decodeRpc(value: unknown): unknown {
  if (isBytes(value)) return fromBase64(value.__u8)
  if (Array.isArray(value)) return value.map(decodeRpc)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = decodeRpc(v)
    return out
  }
  return value
}
