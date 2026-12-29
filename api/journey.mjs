import { strongestFindings } from '../lib/journey-evidence.mjs'
import { monitorJourney } from '../lib/journey-metrics.mjs'
import { journeyLock } from '../lib/journey-lock.mjs'

export const config = { maxDuration: 60 }

async function runSample(run, url, ms, index) {
  const signal = AbortSignal.timeout(ms)
  try {
    return await run(url, { signal })
  } finally {
    // Keep the slot until the browser has actually closed, including on abort.
    if (signal.aborted) throw new Error(`第 ${index + 1} 个商品验证超时`)
  }
}

function storeKey(input) {
  const url = URL.parse(input)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return ''
  return url.hostname.replace(/\.$/, '').replace(/^www\./, '')
}

async function runInteractiveJourney(url, options) {
  // Rejected requests must not load Chromium or Puppeteer on a cold instance.
  const journey = await import('../lib/journey.mjs')
  return journey.runInteractiveJourney(url, options)
}

function busy(res, duplicate) {
  res.setHeader('retry-after', '5')
  res.setHeader('x-journey-busy', duplicate ? 'duplicate' : 'capacity')
  return res.status(429).json({ error: duplicate ? '这家店铺已有购买路径验证在进行。' : '购买路径验证服务繁忙，请稍后重试。' })
}

// Per warm instance: two independent single-product checks, or one multi-product batch.
// Reserve all stores synchronously before starting any browser. Never queue a cart action.
export function createJourneyHandler(run = runInteractiveJourney, timeoutMs, acquire = null) {
  const active = new Set()
  let used = 0
  return async function handler(req, res) {
    res.setHeader('cache-control', 'no-store')
    // The funnel uses a single-store contract that old Worker handlers cannot dispatch.
    const guarded = req.query?.guardedUrl
    if (guarded !== undefined && (typeof guarded !== 'string' || guarded.includes('|') ||
        req.query.url !== undefined || req.query.urls !== undefined)) {
      return res.status(400).json({ error: '购买验证参数冲突。' })
    }
    const input = guarded ?? (Array.isArray(req.query?.url) ? req.query.url[0] : req.query?.url)
    const urls = [...new Set(String(req.query?.urls || input || '').split('|').map(value => value.trim()).filter(Boolean))].slice(0, 3)
    if (!input || input.length > 2048 || !urls.length || urls.some(url => url.length > 2048)) {
      return res.status(400).json({ error: '请输入有效的 Shopify 店铺或商品 URL' })
    }
    const stores = new Set(urls.map(storeKey))
    if (stores.has('')) return res.status(400).json({ error: '请输入有效的 Shopify 店铺或商品 URL' })
    const duplicate = [...stores].some(key => active.has(key))
    const slots = urls.length > 1 ? 2 : 1
    if (duplicate || used + slots > 2) return busy(res, duplicate)
    const start = Date.now()
    let finish, unlock, body, code
    for (const key of stores) active.add(key)
    used += slots
    try {
      if (acquire) {
        try {
          const admission = await acquire(stores, urls.length)
          if (admission === 'capacity') return busy(res, false)
          if (admission === 'paused' || admission === 'daily') {
            res.setHeader('x-journey-busy', admission)
            if (admission === 'paused') return res.status(503).json({ error: '购买路径验证已暂停。' })
            const remaining = 86400000 - (Date.now() + 8 * 3600000) % 86400000
            res.setHeader('retry-after', String(Math.ceil(remaining / 1000)))
            return res.status(429).json({ error: '今日购买路径验证额度不足，北京时间次日零点恢复。' })
          }
          if (admission !== null && typeof admission !== 'function') throw Error('Invalid admission')
          unlock = admission
        } catch {
          console.warn('journey_lock_unavailable')
          return res.status(503).json({ error: '暂时无法确认店铺验证状态，请稍后再试。' })
        }
        if (!unlock) {
          if (process.env.VERCEL_ENV === 'preview') console.info('journey_shared_duplicate')
          return busy(res, true)
        }
      }
      finish = monitorJourney()
      const limit = timeoutMs ?? (urls.length === 1 ? 48000 : 28000)
      const runs = await Promise.allSettled(urls.map((url, index) => runSample(run, url, limit, index)))
      const completed = runs.filter(run => run.status === 'fulfilled').map(run => run.value)
      if (!completed.length) {
        const reason = runs.find(run => run.status === 'rejected')?.reason
        throw reason || new Error('交互式购物流程诊断失败')
      }
      const findings = strongestFindings(completed.flatMap(run => run.findings || []))
      const sampleMatches = findings.map(item => ({ id: item.id, samples: completed.filter(run => (run.findings || []).some(found => found.id === item.id)).length }))
      const sampleRuns = urls.map((url, index) => {
        const run = runs[index]
        return run.status === 'fulfilled'
          ? { product: run.value.product, status: run.value.status, durationMs: run.value.durationMs }
          : { url, status: 'failed', error: run.reason?.message || '该商品验证失败', stage: run.reason?.journeyStage || '未知阶段', elapsedMs: run.reason?.journeyElapsedMs || null }
      })
      const status = sampleRuns.every(sample => sample.status === 'completed') ? 'completed' : 'partial'
      code = 200
      body = { ...completed[0], status, findings, sampleCount: completed.length, sampleTotal: urls.length, sampleMatches, sampleRuns }
    } catch (error) {
      code = 422
      body = { error: error.message || '交互式购物流程诊断失败', stage: error.journeyStage || '', elapsedMs: error.journeyElapsedMs || null }
    } finally {
      if (unlock) {
        try { await unlock() } catch { console.warn('journey_lock_release_deferred') }
      }
      for (const key of stores) active.delete(key)
      used -= slots
      if (body && (process.env.VERCEL || finish)) console.info('journey_direct', {
        samples: urls.length, durationMs: Date.now() - start, nodePeakKiB: process.resourceUsage().maxRSS, ...finish?.()
      })
    }
    // Vercel may freeze an invocation immediately after the response.
    return res.status(code).json(body)
  }
}

export default createJourneyHandler(runInteractiveJourney, undefined, journeyLock())
