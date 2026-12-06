/** Mock Jetsons (developer mode) run on 127.0.0.N; a device on 127.x.x.x counts as one of them. */
export const isMockHost = (host: string): boolean => /^127\./.test(host.trim())

/** "192.168.1.101" → "101". Hostnames are used as they are. */
export function nameFromHost(host: string): string {
  const h = host.trim()
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) ? h.split('.')[3] : h
}
