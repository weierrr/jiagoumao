import { createHash, randomUUID } from 'node:crypto'

// One atomic decision for the entire batch. 90 s exceeds the 60 s function
// lifetime, so a terminated invocation leaves a bounded, conservative hold.
const reserve = `
for _, key in ipairs(KEYS) do
  if redis.call('exists', key) == 1 then return 0 end
end
for _, key in ipairs(KEYS) do redis.call('set', key, ARGV[1], 'EX', 90) end
return 1`
const release = `
local removed = 0
for _, key in ipairs(KEYS) do
  if redis.call('get', key) == ARGV[1] then
    removed = removed + redis.call('del', key)
  end
end
return removed`

export function journeyLock(env = process.env, request = fetch) {
  const { JOURNEY_REDIS_URL: url, JOURNEY_REDIS_TOKEN: token, VERCEL_ENV: stage } = env
  if (!url && !token && !env.VERCEL && !stage) return null

  return async stores => {
    if (!token || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/i.test(url)) throw Error('Lock unavailable')
    const owner = randomUUID()
    const keys = [...stores].map(host => 'journey:{' + (stage || 'local') + '}:' +
      createHash('sha256').update(host).digest('hex'))
    async function execute(script) {
      const response = await request(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(['EVAL', script, String(keys.length), ...keys, owner])
      })
      if (!response.ok) throw Error('Lock unavailable')
      const { result, error } = await response.json()
      if (error || !Number.isInteger(result)) throw Error('Invalid lock result')
      return result
    }
    const result = await execute(reserve)
    if (result === 0) return null
    if (result !== 1) throw Error('Invalid reservation')
    return async () => {
      if (await execute(release) !== keys.length) throw Error('Lock ownership changed')
    }
  }
}
