import type { DeviceStatus } from '../shared/types'

/** POSIX sh, read-only, no sudo. GPU load paths differ between Nano/TX2/Xavier and Orin (JetPack 5/6). */
export const STATUS_SCRIPT = [
  'echo @@HOST; hostname',
  "echo @@MODEL; tr -d '\\000' < /proc/device-tree/model 2>/dev/null; echo",
  'echo @@L4T; head -n1 /etc/nv_tegra_release 2>/dev/null',
  'echo @@UPTIME; cat /proc/uptime',
  'echo @@LOAD; cat /proc/loadavg',
  'echo @@CPU; head -n1 /proc/stat',
  "echo @@MEM; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo",
  'echo @@DISK; df -P / | tail -n1',
  'echo @@GPU; for f in /sys/devices/gpu.0/load /sys/devices/platform/gpu.0/load /sys/devices/platform/bus@0/*.gpu/load /sys/devices/platform/*.gpu/load /sys/devices/*.ga10b/load /sys/devices/platform/*.ga10b/load; do [ -r "$f" ] && { cat "$f"; break; }; done',
  'echo @@TEMP; for z in /sys/class/thermal/thermal_zone*; do echo "$(cat $z/type 2>/dev/null) $(cat $z/temp 2>/dev/null)"; done',
  'true'
].join('\n')

export interface CpuSample {
  idle: number
  total: number
}

type Metrics = Omit<DeviceStatus, 'id' | 'state' | 'error' | 'lastSeen'>

export function parseStatus(output: string, prevCpu?: CpuSample): { status: Metrics; cpu?: CpuSample } {
  const sections: Record<string, string[]> = {}
  let current = ''
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      current = line.slice(2).trim()
      sections[current] = []
    } else if (current && line.trim()) {
      sections[current].push(line.trim())
    }
  }
  const first = (key: string): string | undefined => sections[key]?.[0]
  const status: Metrics = {}

  status.hostname = first('HOST')
  status.model = first('MODEL')

  const l4t = first('L4T')?.match(/R(\d+)\s*\(release\),\s*REVISION:\s*([\d.]+)/)
  if (l4t) status.l4t = `${l4t[1]}.${l4t[2]}`

  const uptime = parseFloat(first('UPTIME') ?? '')
  if (Number.isFinite(uptime)) status.uptimeSec = uptime

  const load = parseFloat(first('LOAD') ?? '')
  if (Number.isFinite(load)) status.load1 = load

  let cpu: CpuSample | undefined
  const cpuFields = first('CPU')?.split(/\s+/).slice(1).map(Number)
  if (cpuFields && cpuFields.length >= 4 && cpuFields.every(Number.isFinite)) {
    const idle = cpuFields[3] + (cpuFields[4] ?? 0)
    const total = cpuFields.slice(0, 8).reduce((a, b) => a + b, 0)
    cpu = { idle, total }
    if (prevCpu && total > prevCpu.total) {
      status.cpuPercent = clampPct(100 * (1 - (idle - prevCpu.idle) / (total - prevCpu.total)))
    }
  }

  const mem: Record<string, number> = {}
  for (const line of sections['MEM'] ?? []) {
    const m = line.match(/^(\w+):\s+(\d+)/)
    if (m) mem[m[1]] = Number(m[2])
  }
  if (mem.MemTotal) {
    status.memTotalMB = Math.round(mem.MemTotal / 1024)
    if (mem.MemAvailable !== undefined) status.memUsedMB = Math.round((mem.MemTotal - mem.MemAvailable) / 1024)
  }

  const diskPct = first('DISK')?.match(/(\d+)%/)
  if (diskPct) status.diskUsedPercent = Number(diskPct[1])

  const gpu = parseInt(first('GPU') ?? '', 10)
  if (Number.isFinite(gpu)) status.gpuPercent = clampPct(gpu / 10)

  const temps: Record<string, number> = {}
  for (const line of sections['TEMP'] ?? []) {
    const [type, raw] = line.split(/\s+/)
    const c = Number(raw) / 1000
    // PMIC-Die reports a fixed placeholder on several modules; out-of-range values mean a disabled sensor.
    if (type && !/pmic/i.test(type) && Number.isFinite(c) && c > -40 && c < 150) temps[type] = Math.round(c * 10) / 10
  }
  if (Object.keys(temps).length) {
    status.temps = temps
    status.maxTempC = Math.max(...Object.values(temps))
  }

  return { status, cpu }
}

function clampPct(v: number): number {
  return Math.round(Math.min(100, Math.max(0, v)))
}
