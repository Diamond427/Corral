import { app } from 'electron'

export function configDir(): string {
  return app.getPath('userData')
}
