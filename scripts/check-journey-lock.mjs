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
const acquire = journeyLock(config, async (_, options) => {
  const command = JSON.parse(options.body)
  key = command[3]
  return Response.json({ result: Number(redis(...command)) })
})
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
  assert.equal(redis('DBSIZE'), '2')
  // Simulate expiry after a function is killed. Its late cleanup cannot delete the new owner.
  redis('PEXPIRE', first, '1')
  await new Promise(resolve => setTimeout(resolve, 20))
  const current = await acquire([a])
  await assert.rejects(old(), /ownership/)
  assert.equal(await acquire([a]), null)
  await current()
  await other()
  const batch = await acquire([a, b])
  assert.equal(await acquire([b]), null)
  await batch()
  assert.equal(redis('DBSIZE'), '0')
  console.log('PASS Redis: atomic batch, TTL, independent stores, owner-only release')
} finally {
  docker('stop', name)
}
