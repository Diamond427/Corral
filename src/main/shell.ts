/** Single-quotes a string for POSIX sh. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Set by `execAsRoot`, because sudo changes $HOME to root's home. */
const LOGIN_HOME = '"${JM_HOME:-$HOME}"'

/** `~/x` is expanded against the login user's home, also when the command runs as root. */
export function quotePath(p: string): string {
  const path = p.trim()
  if (path === '~') return LOGIN_HOME
  if (path.startsWith('~/')) return `${LOGIN_HOME}/${shellQuote(path.slice(2))}`
  return shellQuote(path)
}
