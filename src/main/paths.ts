import { app } from 'electron'
import path from 'node:path'

export function configDir(): string {
  return app.getPath('userData')
}

/**
 * Checks and programs live next to the executable so they travel with the app. The portable exe runs from a temp
 * folder, so electron-builder passes its real location in PORTABLE_EXECUTABLE_DIR. In development: the project root.
 */
export function checksFilePath(): string {
  const dir =
    process.env.PORTABLE_EXECUTABLE_DIR ?? (app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath())
  return path.join(dir, 'jetson-checks.json')
}
