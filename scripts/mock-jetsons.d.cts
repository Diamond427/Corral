export interface MockOptions {
  count?: number
  basePort?: number
  password?: string
  spread?: boolean
  log?(message: string): void
}

export function startMocks(options?: MockOptions): Promise<{ hosts: { host: string; port: number }[]; close(): Promise<void> }>
