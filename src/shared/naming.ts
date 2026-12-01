/** "192.168.1.101" → "101". Hostnames are used as they are. */
export function nameFromHost(host: string): string {
  const h = host.trim()
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) ? h.split('.')[3] : h
}
