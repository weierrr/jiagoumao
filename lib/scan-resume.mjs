import { randomUUID } from 'node:crypto'
import { StoreLimit } from './store-limit.mjs'

// Single-process checkpoints for public storefront GETs. No cookies, disk or client HTML.
const pending = new Map()
const lifetime = 600_000
const maxBytes = 32 * 1024 * 1024
let bytes = 0

function remove(id) {
  const entry = pending.get(id)
  clearTimeout(entry.timer)
  bytes -= entry.size
  pending.delete(id)
}

export async function resumableScan(input, id, scan, fetchPage) {
  const saved = pending.get(id)
  if (id !== undefined) {
    if (!saved || saved.input !== input || Date.now() >= saved.expires) {
      return [409, {reason:'checkpoint_expired', error:'体检进度已失效，请重新体检。'}]
    }
    const wait = Math.ceil((saved.ready - Date.now()) / 1000)
    if (wait > 0) return [429, {...saved.notice, retryAfter:wait}]
    // Claim before the first await. Concurrent or replayed requests cannot reuse it.
    remove(id)
  }
  const pages = saved?.pages ?? new Map()
  const expires = saved?.expires ?? Date.now() + lifetime
  async function read(url, accept) {
    if (pages.has(url)) return pages.get(url)
    const page = await fetchPage(url, accept)
    pages.set(url, page)
    return page
  }
  try {
    return [200, await scan(input, read)]
  } catch (error) {
    if (!(error instanceof StoreLimit)) throw error
    const ready = Date.now() + error.retryAfter * 1000
    if (!pages.size || ready >= expires) return [429, error.data]
    const size = [...pages.values()].reduce((sum, page) => sum + page.body.length * 2, 0)
    if (size + bytes > maxBytes || pending.size >= 16) return [429, error.data]
    const resume = randomUUID()
    const notice = {...error.data, resume, completed:pages.size}
    const timer = setTimeout(() => remove(resume), expires - Date.now())
    timer.unref()
    pending.set(resume, {input, pages, ready, expires, size, timer, notice})
    bytes += size
    return [429, notice]
  }
}
