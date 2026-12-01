/** Single-quotes a string for POSIX sh. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** `~/x` is expanded against the login user's home; with sudo that is root's home on Ubuntu. */
export function quotePath(p: string): string {
  const path = p.trim()
  if (path === '~') return '"$HOME"'
  if (path.startsWith('~/')) return `"$HOME"/${shellQuote(path.slice(2))}`
  return shellQuote(path)
}
