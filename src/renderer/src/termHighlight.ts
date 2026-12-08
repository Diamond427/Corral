/** One word (or phrase) recolored in new terminal output. */
export interface TermHighlight {
  id: string
  word: string
  /** `#RRGGBB` */
  color: string
}

export const HIGHLIGHT_COLORS: { label: string; color: string }[] = [
  { label: 'Green', color: '#8fcf3c' },
  { label: 'Red', color: '#f2736b' },
  { label: 'Yellow', color: '#e3b341' },
  { label: 'Blue', color: '#6cb6ff' },
  { label: 'Cyan', color: '#56d4dd' },
  { label: 'Magenta', color: '#d2a8ff' },
  { label: 'Orange', color: '#e09a4a' },
  { label: 'White', color: '#f0f3f6' }
]

const HIGHLIGHT_KEY = 'jm.termHighlights'
const FONT_KEY = 'jm.termFontSize'
export const TERM_FONT_MIN = 10
export const TERM_FONT_MAX = 28
export const TERM_FONT_DEFAULT = 13

export function loadTermFontSize(): number {
  const n = Number(localStorage.getItem(FONT_KEY))
  if (!Number.isFinite(n)) return TERM_FONT_DEFAULT
  return Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, Math.round(n)))
}

export function saveTermFontSize(size: number): void {
  localStorage.setItem(FONT_KEY, String(Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, Math.round(size)))))
}

export function loadTermHighlights(): TermHighlight[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HIGHLIGHT_KEY) || '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .map((row, i) => {
        const r = row as Partial<TermHighlight>
        const word = typeof r.word === 'string' ? r.word : ''
        const color = typeof r.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.color) ? r.color : '#8fcf3c'
        const id = typeof r.id === 'string' && r.id ? r.id : `h${i}`
        return { id, word, color }
      })
      .filter((r) => r.word.trim())
  } catch {
    return []
  }
}

export function saveTermHighlights(rows: TermHighlight[]): void {
  localStorage.setItem(
    HIGHLIGHT_KEY,
    JSON.stringify(rows.filter((r) => r.word.trim()).map(({ id, word, color }) => ({ id, word: word.trim(), color })))
  )
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hexToAnsi(color: string): string {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(color)
  if (!m) return '38;5;2'
  return `38;2;${parseInt(m[1], 16)};${parseInt(m[2], 16)};${parseInt(m[3], 16)}`
}

/** Colorizes plain text (no ESC sequences) with the configured words. */
export function colorizePlain(text: string, rules: TermHighlight[]): string {
  const active = rules.filter((r) => r.word.trim()).sort((a, b) => b.word.length - a.word.length)
  if (!active.length || !text) return text
  const re = new RegExp(active.map((r) => escapeRegExp(r.word.trim())).join('|'), 'gi')
  return text.replace(re, (match) => {
    const rule = active.find((r) => r.word.trim().toLowerCase() === match.toLowerCase())
    if (!rule) return match
    return `\x1b[${hexToAnsi(rule.color)}m${match}\x1b[39m`
  })
}

/**
 * Applies highlights to a stream chunk while leaving existing ANSI alone. Keeps a short carry so a word split
 * across packets can still match.
 */
export class StreamHighlighter {
  private carry = ''
  private rules: TermHighlight[] = []

  setRules(rules: TermHighlight[]): void {
    this.rules = rules
    // Drop carry if rules emptied — nothing to complete.
    if (!rules.length) this.carry = ''
  }

  push(chunk: string): string {
    if (!this.rules.some((r) => r.word.trim())) {
      const out = this.carry + chunk
      this.carry = ''
      return out
    }
    const parts = (this.carry + chunk).split(/(\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.)/)
    this.carry = ''
    let out = ''
    const maxHold = Math.max(0, ...this.rules.map((r) => r.word.trim().length)) - 1
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (!part) continue
      if (part.startsWith('\x1b')) {
        out += part
        continue
      }
      // Last plain segment: hold a suffix that might start a match.
      if (i === parts.length - 1 && maxHold > 0) {
        const hold = suffixPrefix(part, this.rules, maxHold)
        out += colorizePlain(part.slice(0, part.length - hold.length), this.rules)
        this.carry = hold
      } else {
        out += colorizePlain(part, this.rules)
      }
    }
    return out
  }
}

/** Longest suffix of `text` that is a case-insensitive prefix of some highlight word (up to `maxHold`). */
function suffixPrefix(text: string, rules: TermHighlight[], maxHold: number): string {
  const words = rules.map((r) => r.word.trim().toLowerCase()).filter(Boolean)
  const n = Math.min(maxHold, text.length)
  for (let len = n; len > 0; len--) {
    const suf = text.slice(-len).toLowerCase()
    if (words.some((w) => w.startsWith(suf))) return text.slice(-len)
  }
  return ''
}
