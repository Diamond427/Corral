import type { DeviceStatus, JetsonApi } from '../../shared/types'

declare global {
  interface Window {
    api: JetsonApi
  }
}

export const api = window.api

export function formatUptime(sec?: number): string {
  if (sec === undefined) return '–'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  return `${m}m`
}

export function stateLabel(s?: DeviceStatus): string {
  switch (s?.state) {
    case 'online':
      return 'Online'
    case 'connecting':
      return 'Connecting'
    case 'error':
      return 'Error'
    default:
      return 'Offline'
  }
}

export function levelClass(pct?: number, warn = 70, crit = 90): string {
  if (pct === undefined) return ''
  if (pct >= crit) return 'crit'
  if (pct >= warn) return 'warn'
  return 'ok'
}
