import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { createJourneyHandler } from '../api/journey.mjs'
import { isCheckoutPath } from '../lib/journey.mjs'
import { merchandiseProducts } from '../lib/product-sampling.mjs'

const lamp = 'https://fixture.example/products/lamp'
const success = { status: 'completed', findings: [{ id: 'bundle' }] }
async function call(handler, urls = lamp) {
  const headers = {}
  return handler({ query: { url: lamp, urls } }, {
    setHeader(key, value) { headers[key] = value },
    status(code) { this.code = code; return this },
    json(body) { return { code: this.code, body, headers } }
  })
}

test('stale worker setting never dispatches a job, even on failure', async t => {
  const old = process.env.BROWSER_WORKER_URL
  process.env.BROWSER_WORKER_URL = 'https://worker.invalid'
  t.after(() => {
    if (old === undefined) delete process.env.BROWSER_WORKER_URL
    else process.env.BROWSER_WORKER_URL = old
  })
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request') })
  let count = 0
  const handler = createJourneyHandler(async () => {
    if (++count === 1) throw new Error('browser unavailable')
    return success
  })
  assert.equal((await call(handler)).code, 422)
  const result = await call(handler, [lamp, lamp].join('|'))
  assert.equal(result.code, 200)
  assert.equal(result.body.status, 'completed')
  assert.equal(count, 2)
  assert.equal(network.mock.callCount(), 0)
})

test('rejects overlap without queuing or replaying, releases after cleanup', async () => {
  const done = Promise.withResolvers()
  let starts = 0
  const handler = createJourneyHandler(async () => { starts++; await done.promise; return success })
  const first = call(handler)
  const busy = await call(handler)
  assert.equal(busy.code, 429)
  assert.equal(busy.headers['retry-after'], '5')
  assert.equal(starts, 1)
  done.resolve()
  assert.equal((await first).code, 200)
  assert.equal((await call(handler)).code, 200)
})

test('timeout aborts and keeps the slot during cleanup', async () => {
  const closing = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const handler = createJourneyHandler(async (_, { signal }) => {
    signal.addEventListener('abort', () => closing.resolve(), { once: true })
    await closed.promise
    return success
  }, 15)
  const first = call(handler)
  await Promise.race([closing.promise, sleep(1500).then(() => assert.fail('missing abort'))])
  assert.equal((await call(handler)).code, 429)
  closed.resolve()
  const result = await first
  assert.equal(result.code, 422)
  assert.match(result.body.error, /超时/)
  assert.equal((await call(handler)).code, 200)
})

test('mixed outcomes never imply a fully verified batch', async () => {
  const handler = createJourneyHandler(async url => {
    if (url.endsWith('2')) return { ...success, status: 'partial' }
    if (url.endsWith('3')) throw new Error('unavailable')
    return success
  })
  const { body } = await call(handler, [lamp, lamp+'2', lamp+'3', lamp+'4'].join('|'))
  assert.equal(body.status, 'partial')
  assert.deepEqual(body.sampleRuns.map(r => r.status), ['completed', 'partial', 'failed'])
  assert.deepEqual(body.sampleMatches, [{ id: 'bundle', samples: 2 }])
  assert.equal(body.sampleTotal, 3)
  assert.equal(body.sampleCount, 2)
})

test('checkout must be a path segment, not a host, return URL or fragment', () => {
  for (const path of ['/checkout', '/en/checkouts/cn/123', '/pay/abc']) assert.ok(isCheckoutPath('https://fixture.example'+path))
  for (const path of ['/cart', '/login?return_url=/checkout', '/#checkout', '/paywall']) assert.ok(!isCheckoutPath('https://checkout.example'+path))
})

test('merchandise sampling excludes protection while retaining service-only stores', () => {
  const service = { title: 'Shipping Protection' }, lamp = { title: 'Wall Light' }
  assert.deepEqual(merchandiseProducts([service, lamp]), [lamp])
  assert.deepEqual(merchandiseProducts([service]), [service])
})
