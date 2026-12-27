import { monitorJourney } from '../lib/journey-metrics.mjs'
import { runInteractiveJourney } from '../lib/journey.mjs'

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

// One batch per warm function instance. Separate instances scale independently.
export function createJourneyHandler(run = runInteractiveJourney, timeoutMs) {
  let active = false
  return async function handler(req, res) {
    res.setHeader('cache-control', 'no-store')
    const input = Array.isArray(req.query?.url) ? req.query.url[0] : req.query?.url
    const urls = [...new Set(String(req.query?.urls || input || '').split('|').map(value => value.trim()).filter(Boolean))].slice(0, 3)
    if (!input || input.length > 2048 || !urls.length || urls.some(url => url.length > 2048)) {
      return res.status(400).json({ error: '请输入有效的 Shopify 店铺或商品 URL' })
    }
    if (active) {
      res.setHeader('retry-after', '5')
      return res.status(429).json({ error: '购买路径验证服务繁忙，请稍后重试。' })
    }
    active = true
    const start = Date.now()
    const finish = monitorJourney()
    try {
      const limit = timeoutMs ?? (urls.length === 1 ? 48000 : 28000)
      const runs = await Promise.allSettled(urls.map((url, index) => runSample(run, url, limit, index)))
      const completed = runs.filter(run => run.status === 'fulfilled').map(run => run.value)
      if (!completed.length) {
        const reason = runs.find(run => run.status === 'rejected')?.reason
        throw reason || new Error('交互式购物流程诊断失败')
      }
      const findings = [...new Map(completed.flatMap(run => run.findings || []).map(item => [item.id, item])).values()]
      const sampleMatches = findings.map(item => ({ id: item.id, samples: completed.filter(run => (run.findings || []).some(found => found.id === item.id)).length }))
      const sampleRuns = urls.map((url, index) => {
        const run = runs[index]
        return run.status === 'fulfilled'
          ? { product: run.value.product, status: run.value.status, durationMs: run.value.durationMs }
          : { url, status: 'failed', error: run.reason?.message || '该商品验证失败', stage: run.reason?.journeyStage || '未知阶段', elapsedMs: run.reason?.journeyElapsedMs || null }
      })
      const status = sampleRuns.every(sample => sample.status === 'completed') ? 'completed' : 'partial'
      return res.status(200).json({ ...completed[0], status, findings, sampleCount: completed.length, sampleTotal: urls.length, sampleMatches, sampleRuns })
    } catch (error) {
      return res.status(422).json({ error: error.message || '交互式购物流程诊断失败', stage: error.journeyStage || '', elapsedMs: error.journeyElapsedMs || null })
    } finally {
      active = false
      if (process.env.VERCEL || finish) console.info('journey_direct', {
        samples: urls.length, durationMs: Date.now() - start, nodePeakKiB: process.resourceUsage().maxRSS, ...finish?.()
      })
    }
  }
}

export default createJourneyHandler()
