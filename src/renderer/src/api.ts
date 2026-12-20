import type { DeviceStatus, AppApi } from '../../shared/types'

declare global {
  interface Window {
    api: AppApi
    /** True when this page is the Chrome copy served by Settings → Web server. */
    corralWeb?: boolean
    jmSelftest?: boolean
    /** Selftest-only: collect live tab state the way a drag does. */
    __corralParkDevice?(deviceId: string): import('../../shared/types').DeviceTabPark | undefined
    __corralParkFile?(fileId: string): import('../../shared/types').FileTab | undefined
    __corralSetPreviewDraft?(text: string): void
  }
}

/** Looks up `window.api` on each call so the Chrome bridge can be installed before React mounts. */
export const api: AppApi = new Proxy({} as AppApi, {
  get(_target, prop) {
    const value = window.api[prop as keyof AppApi]
    return typeof value === 'function' ? (value as (...args: never[]) => unknown).bind(window.api) : value
  }
})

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
