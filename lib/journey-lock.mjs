import { createHash, randomUUID } from 'node:crypto'

// Store keys stay compatible with earlier deployments. The four keys after the stores
// are the pause flag, today's sample count and two expiring global slots.
// No counter decrement on release: even a failed sample may have used CPU.
const reserve = `
local stores = #KEYS - 4
-- Only production reservations append a database-owned, persistent host binding.
-- Never create it from the app or require it to release an in-flight lease.
if ARGV[4] then
  local binding = KEYS[#KEYS]
  if redis.call('get', binding) ~= ARGV[4] or redis.call('ttl', binding) ~= -1 then return -2 end
  stores = stores - 1
end
local samples = tonumber(ARGV[2])
if redis.call('exists', KEYS[stores+1]) == 1 then return -2 end
for i=1,stores do
  if redis.call('exists', KEYS[i]) == 1 then return 0 end
end
local counter = KEYS[stores+2]
if tonumber(redis.call('get',counter) or '0') + samples > tonumber(ARGV[3]) then return -3 end
local slots = {}
-- Only inspect the two slots. A production host binding follows them.
for i=stores+3,stores+4 do
  if redis.call('exists',KEYS[i]) == 0 then table.insert(slots,KEYS[i]) end
end
local needed = math.min(samples,2)
if #slots < needed then return -1 end
redis.call('incrby',counter,samples)
redis.call('expire',counter,172800)
for i=1,stores do redis.call('set', KEYS[i], ARGV[1], 'EX', 90) end
for i=1,needed do redis.call('set', slots[i], ARGV[1], 'EX', 90) end
return 1`

// A late cleanup cannot release another invocation's slot or reset its quota.
const release = `
local removed = 0
for i,key in ipairs(KEYS) do
  if (i <= #KEYS-4 or i > #KEYS-2) and redis.call('get', key) == ARGV[1] then
    removed = removed + redis.call('del', key)
  end
end
if removed ~= #KEYS-4+math.min(tonumber(ARGV[2]),2) then return -1 end
return 1`

export function journeyLock(env = process.env, request = fetch, now = Date.now) {
  const stage = env.VERCEL_ENV
  if (env.JOURNEY_DISABLED && env.JOURNEY_DISABLED !== '0') return async () => 'paused'
  const production = stage === 'production' || (!stage && env.NODE_ENV === 'production')
  // Never inherit Preview credentials or a default spend allowance in production.
  const scoped = env.JOURNEY_PRODUCTION_REDIS_URL || env.JOURNEY_PRODUCTION_REDIS_TOKEN
  const generic = env.JOURNEY_REDIS_URL || env.JOURNEY_REDIS_TOKEN
  if ((production ? generic : scoped) || (env.VERCEL && !stage)) return async () => 'paused'
  const url = production ? env.JOURNEY_PRODUCTION_REDIS_URL : env.JOURNEY_REDIS_URL
  const token = production ? env.JOURNEY_PRODUCTION_REDIS_TOKEN : env.JOURNEY_REDIS_TOKEN
  if (!url && !token && !env.VERCEL && !stage && !production && !env.JOURNEY_DAILY_LIMIT) return null
  const prefix = 'journey:{' + (stage || (production ? 'production' : 'local')) + '}:'
  const limit = env.JOURNEY_DAILY_LIMIT ?? (production ? '' : '30')
  return async (stores, samples = stores.size ?? stores.length) => {
    if (!token || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/i.test(url) ||
        !/^[1-9]\d{0,5}$/.test(limit) || !Number.isInteger(samples) || samples < 1 || samples > 3) {
      throw Error('Lock unavailable')
    }
    const owner = randomUUID()
    const keys = [...stores].map(host => prefix + createHash('sha256').update(host).digest('hex'))
    if (!keys.length || keys.length > samples) throw Error('Invalid reservation')
    // Beijing calendar day. Expiry only cleans old buckets, never defines the reset.
    const day = new Date(now() + 8 * 3600000).toISOString().slice(0, 10)
    keys.push(prefix + 'paused', prefix + 'daily:' + day, prefix + 'slot:1', prefix + 'slot:2')
    async function execute(script) {
      const bind = production && script === reserve
      const commandKeys = bind ? [...keys, prefix + 'approved-host'] : keys
      const args = [owner, String(samples), String(limit)]
      if (bind) args.push(new URL(url).hostname)
      const response = await request(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(['EVAL', script, String(commandKeys.length), ...commandKeys, ...args])
      })
      if (!response.ok) throw Error('Lock unavailable')
      const { result, error } = await response.json()
      if (error || !Number.isInteger(result)) throw Error('Invalid lock result')
      return result
    }
    const result = await execute(reserve)
    if (result === 0) return null
    if (result === -1) return 'capacity'
    if (result === -2) return 'paused'
    if (result === -3) return 'daily'
    if (result !== 1) throw Error('Invalid reservation')
    return async () => {
      if (await execute(release) !== 1) throw Error('Lock ownership changed')
    }
  }
}
