import type { DeviceStatus, JetsonApi } from '../../shared/types'

declare global {
  interface Window {
    api: JetsonApi
  }
}

export const api = window.api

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
