import type { DeviceStatus, AppApi } from '../../shared/types'

declare global {
  interface Window {
    api: AppApi
  }
}

export const api = window.api

/** Drops the "Error invoking remote method …" prefix Electron adds to errors thrown in the main process. */
export function errorText(err: unknown): string {
  return String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}

export function stateLabel(s?: DeviceStatus): string {
  switch (s?.state) {
    case 'online':
      return 'Online'
    case 'connecting':
      return 'Checking…'
    default:
      return 'Offline'
  }
}
