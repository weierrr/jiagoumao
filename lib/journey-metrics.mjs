import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const instance = randomUUID().slice(0, 12)

// Linux /proc stat fields 14–17 include the process and waited-for children.
// Slice after comm: a process name may itself contain spaces or parentheses.
export function cpuTicks(stat) {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)
  const ticks = fields.slice(11, 15).map(Number)
  if (ticks.length !== 4 || !ticks.every(Number.isSafeInteger)) throw Error('stat unavailable')
  return ticks.reduce((sum, value) => sum + value, 0)
}

function read(path) {
  return readFileSync('/proc/' + path, 'utf8')
}

function ticks() {
  try { return cpuTicks(read('self/stat')) } catch { return null }
}

// Follow child PIDs only. A process can exit between reads. Count shared pages
// in each RSS, so the sum is a diagnostic sample, not billable memory.
export function sampleTree(pid, source = read, seen = new Set()) {
  if (seen.has(pid)) return 0
  seen.add(pid)
  const status = source(pid + '/status')
  const rss = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1])
  if (!Number.isFinite(rss)) throw Error('RSS unavailable')
  const children = source(pid + '/task/' + pid + '/children').trim()
  if (!children) return rss
  return children.split(/\s+/).reduce((sum, id) => sum + sampleTree(Number(id), source, seen), rss)
}

export function monitorJourney() {
  if (process.env.VERCEL_ENV !== 'preview' || process.platform !== 'linux') return
  const before = ticks()
  const nodeStart = process.cpuUsage()
  let peak = 0, samples = 0, maxProcesses = 0, missed = 0
  const timer = setInterval(() => {
    const seen = new Set()
    try {
      peak = Math.max(peak, sampleTree(process.pid, read, seen))
      maxProcesses = Math.max(maxProcesses, seen.size)
      samples++
    } catch { missed++ }
  }, 250)
  timer.unref()
  return () => {
    clearInterval(timer)
    const after = ticks()
    const cpu = process.cpuUsage(nodeStart)
    return {
      instance, nodeCpuMs: Math.round((cpu.user + cpu.system) / 1000),
      cpuTicksWithReapedChildren: before == null || after == null ? null : after - before,
      treePeakKiB: maxProcesses > 1 ? peak : null, maxProcesses, rssSamples: samples, missed
    }
  }
}
