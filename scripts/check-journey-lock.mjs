// Optional integration check. Only use an isolated local Redis container.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { journeyLock } from '../lib/journey-lock.mjs'

const name = 'journey-lock-' + randomUUID()
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 15000 }).trim()
const redis = (...args) => docker('exec', name, 'redis-cli', '--raw', ...args)
const config = { JOURNEY_REDIS_URL: 'https://fixture.upstash.io', JOURNEY_REDIS_TOKEN: 'offline' }
let key
const transport = async (_, options) => {
  const command = JSON.parse(options.body)
  key = command[3]
  return Response.json({ result: Number(redis(...command)) })
}
let now = Date.parse('2026-12-29T15:59:00Z')
const instance = (stage = 'preview', limit = '30') => journeyLock({
  ...(stage === 'production' ? {
    JOURNEY_PRODUCTION_REDIS_URL: config.JOURNEY_REDIS_URL, JOURNEY_PRODUCTION_REDIS_TOKEN: 'offline'
  } : config), VERCEL_ENV: stage, JOURNEY_DAILY_LIMIT: limit
}, transport, () => now)
const acquire = instance()
docker('run', '--pull=never', '--rm', '-d', '--network', 'none', '--memory', '64m',
  '--name', name, 'redis:6-alpine', 'redis-server', '--save', '', '--appendonly', 'no')
try {
  const a = 'a.example', b = 'b.example'
  const old = await acquire([a])
  const first = key
  const ttl = Number(redis('TTL', first))
  assert.ok(ttl > 60 && ttl <= 90)
  assert.equal(await acquire([b, a]), null)
  const other = await acquire([b])
  assert.equal(redis('GET', 'journey:{preview}:daily:2026-12-29'), '2')
  assert.equal(await instance()(['c.example']), 'capacity')
  // Simulate expiry after a function is killed. Its late cleanup cannot delete the new owner.
  redis('PEXPIRE', first, '1')
  redis('PEXPIRE', 'journey:{preview}:slot:1', '1')
  await new Promise(resolve => setTimeout(resolve, 20))
  const current = await acquire([a])
  await assert.rejects(old(), /ownership/)
  assert.equal(await acquire([a]), null)
  await current()
  await other()
  const batch = await acquire([a, b])
  assert.equal(await acquire([b]), null)
  await batch()
  assert.equal(redis('DBSIZE'), '1') // only the counter
  assert.equal(redis('GET', 'journey:{preview}:daily:2026-12-29'), '5')
  assert.ok(Number(redis('TTL', 'journey:{preview}:daily:2026-12-29')) > 86400)
  const left = instance('production', '4'), right = instance('production', '4')
  const counter = 'journey:{production}:daily:2026-12-29'
  const flag = 'journey:{production}:paused'
  const binding = 'journey:{production}:approved-host'
  assert.equal(await left([a]), 'paused')
  redis('SET', binding, 'wrong.upstash.io')
  assert.equal(await right([a]), 'paused')
  redis('SET', binding, 'fixture.upstash.io', 'EX', '600')
  assert.equal(await left([a]), 'paused')
  assert.equal(redis('EXISTS', counter), '0')
  redis('SET', binding, 'fixture.upstash.io')
  const running = await left([a])
  redis('DEL', binding)
  assert.equal(await right([b]), 'paused')
  redis('SET', binding, 'fixture.upstash.io')
  redis('SET', flag, '1')
  assert.equal(await right([b]), 'paused')
  await running()
  assert.equal(redis('GET', counter), '1')
  assert.equal(redis('GET', flag), '1')
  const isolated = await acquire([a])
  redis('DEL', flag)
  const parallel = await right([a])
  assert.equal(await left([b], 2), 'capacity')
  assert.equal(redis('GET', counter), '2')
  await parallel()
  await isolated()
  assert.equal(await left([b], 3), 'daily')
  const last = await right([b], 2)
  await last()
  assert.equal(await left([a]), 'daily')
  assert.equal(redis('GET', counter), '4')
  now += 60000
  const tomorrow = await left([b], 3)
  assert.equal(await right([a]), 'capacity')
  await tomorrow()
  assert.equal(redis('GET', 'journey:{production}:daily:2026-12-30'), '3')
  assert.equal(redis('GET', counter), '4')
  assert.equal(redis('GET', binding), 'fixture.upstash.io')
  redis('DEL', binding)
  assert.equal(redis('DBSIZE'), '3')
  console.log('PASS Redis: global capacity, pause/drain, isolation, daily sample budget and Beijing midnight')
  console.log('PASS Redis: atomic batch, TTL, independent stores, owner-only release')
} finally {
  docker('stop', name)
}
