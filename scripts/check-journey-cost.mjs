// Observe only this test's disposable, networkless Redis. Never attach to a real database.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { journeyLock } from '../lib/journey-lock.mjs'

const name = 'journey-cost-' + randomUUID()
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 15000 }).trim()
const redis = (...args) => docker('exec', name, 'redis-cli', '--raw', ...args)
const url = 'https://fixture.upstash.io'
const transport = async (_, options) => Response.json({ result: Number(redis(...JSON.parse(options.body))) })
const production = journeyLock({
  VERCEL_ENV: 'production', JOURNEY_PRODUCTION_REDIS_URL: url,
  JOURNEY_PRODUCTION_REDIS_TOKEN: 'offline', JOURNEY_DAILY_LIMIT: '2'
}, transport, () => 0)
const preview = journeyLock({
  VERCEL_ENV: 'preview', JOURNEY_REDIS_URL: url, JOURNEY_REDIS_TOKEN: 'offline'
}, transport, () => 0)
const site = ['fixture.example']
docker('run', '--rm', '-d', '--pull=never', '--network', 'none', '--memory', '64m', '--name', name,
  'redis:6-alpine', 'redis-server', '--save', '', '--appendonly', 'no')
try {
  redis('SET', 'journey:{production}:approved-host', 'fixture.upstash.io')
  const monitor = spawn('docker', ['exec', name, 'redis-cli', '--raw', 'MONITOR'], { timeout: 15000 })
  const reader = createInterface({ input: monitor.stdout })[Symbol.asyncIterator]()
  assert.equal((await reader.next()).value, 'OK')
  // Upstash bills the outer EVAL and the calls made inside it. Exclude fixture setup.
  async function measure(label, maximum, run) {
    const result = await run()
    const marker = randomUUID()
    redis('ECHO', marker)
    let count = 0
    for (;;) {
      const { value, done } = await reader.next()
      assert(!done, 'Redis monitor ended early')
      if (value.includes(marker)) break
      if (/\] "eval"/i.test(value) || value.includes('[0 lua]')) count++
    }
    assert(count > 1 && count <= maximum, label + ' commands: ' + count)
    console.log(label, count)
    return result
  }
  const release = await measure('production reserve', 12, () => production(site))
  assert.equal(await measure('duplicate', 5, () => production(site)), null)
  await measure('production release', 6, release)
  redis('SET', 'journey:{production}:paused', '1')
  assert.equal(await measure('paused', 4, () => production(site)), 'paused')
  redis('DEL', 'journey:{production}:paused')
  assert.equal(await measure('daily', 6, () => production(site, 2)), 'daily')
  const finish = await measure('preview reserve', 10, () => preview(site))
  await measure('preview release', 6, finish)
} finally {
  docker('stop', name)
}
