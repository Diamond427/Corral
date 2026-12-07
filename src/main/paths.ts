import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export const APP_NAME = 'Corral'
const DATA_DIR = 'corral'
const CATALOG_FILE = 'corral-catalog.json'
/** Names from before the app was renamed (it was "Jetson Manager"). */
const OLD_DATA_DIR = 'jetson-manager'
const OLD_CATALOG_FILE = 'jetson-checks.json'

/**
 * Points userData at %APPDATA%\corral. The first time, the settings, vault, history and window preferences of the
 * old "Jetson Manager" folder are copied over (through a temporary folder, so a failed copy is retried next start);
 * the old folder is left untouched. Call before anything uses userData.
 */
export function useDataDir(): void {
  const appData = app.getPath('appData')
  const dir = path.join(appData, DATA_DIR)
  const old = path.join(appData, OLD_DATA_DIR)
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    const tmp = `${dir}.copying`
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
      fs.mkdirSync(tmp, { recursive: true })
      for (const name of fs.readdirSync(old)) {
        if (name.endsWith('.json') || name === 'Local Storage')
          fs.cpSync(path.join(old, name), path.join(tmp, name), { recursive: true })
      }
      fs.renameSync(tmp, dir)
    } catch (err) {
      console.error(`Could not copy settings from ${old}:`, (err as Error).message)
    }
  }
  app.setPath('userData', dir)
}

export function configDir(): string {
  return app.getPath('userData')
}

/**
 * Programs, checks and actions live next to the executable so they travel with the app. The portable exe runs from a
 * temp folder, so electron-builder passes its real location in PORTABLE_EXECUTABLE_DIR. In development: the project
 * root. A `jetson-checks.json` there from before the rename is copied once (and left in place).
 */
export function checksFilePath(): string {
  const dir =
    process.env.PORTABLE_EXECUTABLE_DIR ?? (app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath())
  const file = path.join(dir, CATALOG_FILE)
  const old = path.join(dir, OLD_CATALOG_FILE)
  if (!fs.existsSync(file) && fs.existsSync(old)) {
    try {
      fs.copyFileSync(old, file, fs.constants.COPYFILE_EXCL)
    } catch (err) {
      console.error(`Could not copy ${old}:`, (err as Error).message)
    }
  }
  return file
}
