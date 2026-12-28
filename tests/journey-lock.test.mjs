import test from 'node:test'
import assert from 'node:assert/strict'
import { journeyLock } from '../lib/journey-lock.mjs'
import { createJourneyHandler } from '../api/journey.mjs'

const env = { VERCEL_ENV: 'preview', JOURNEY_REDIS_URL: 'https://fixture.upstash.io', JOURNEY_REDIS_TOKEN: 'fixture' }
const lamp = 'https://fixture.example/products/lamp'
const success = { status: 'completed', findings: [] }
function invoke(handler, url = lamp) {
  const headers = {}
  return handler({ query: { url } }, {
    setHeader(k, v) { headers[k] = v },
    status(code) { this.code = code; return this },
    json(body) { return { code: this.code, headers, body } }
  })
}

test('reserve before dispatch, preserve busy contract across independent handlers, await cleanup', async () => {
  const commands = []
  const started = Promise.withResolvers()
  const closing = Promise.withResolvers()
  const lock = journeyLock(env, async (url, request) => {
    assert.equal(url, env.JOURNEY_REDIS_URL)
    assert.equal(request.redirect, 'error')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, 'Bearer fixture')
    assert.ok(request.signal)
    const cmd = JSON.parse(request.body)
    assert.equal(cmd[0], 'EVAL')
    assert.equal(cmd[2], '1')
    assert.ok(!request.body.includes('fixture'))
    commands.push(cmd)
    if (commands.length === 3) await closing.promise
    return Response.json({ result: commands.length === 2 ? 0 : 1 })
  })
  let launches = 0
  const run = async () => { launches++; started.resolve(); return success }
  const left = createJourneyHandler(run, 1000, lock)
  const right = createJourneyHandler(run, 1000, lock)
  const hold = Promise.withResolvers()
  const first = createJourneyHandler(async () => { await run(); await hold.promise; return success }, 1000, lock)
  const pending = invoke(first)
  await started.promise
  const busy = await invoke(right, 'http://www.FIXTURE.example.:8080/products/another')
  assert.equal(busy.code, 429)
  assert.equal(busy.headers['x-journey-busy'], 'duplicate')
  assert.equal(busy.headers['retry-after'], '5')
  assert.equal(launches, 1)
  assert.equal(commands[0][3], commands[1][3])
  assert.notEqual(commands[0][4], commands[1][4])
  hold.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(commands.length, 3)
  assert.deepEqual(commands[2].slice(2), commands[0].slice(2))
  assert.equal((await invoke(first)).code, 429)
  closing.resolve()
  assert.equal((await pending).code, 200)
  assert.equal((await invoke(left)).code, 200)
})

test('missing, untrusted or unavailable lock fails closed without echoing secrets or exhausting slots', async t => {
  t.mock.method(console, 'warn', () => {})
  let launches = 0
  const run = async () => { launches++; return success }
  assert.equal(journeyLock({}), null)
  for (const config of [{ VERCEL: '1' }, { VERCEL_ENV: 'production' }, { ...env, JOURNEY_REDIS_TOKEN: '' },
    { ...env, JOURNEY_REDIS_URL: 'https://fixture.upstash.io.bad.example' }]) {
    let sent = 0
    const check = createJourneyHandler(run, 1000, journeyLock(config, () => { sent++ }))
    assert.equal((await invoke(check)).code, 503)
    assert.equal(sent, 0)
  }
  const responses = [() => { throw Error('private') }, () => new Response('private', { status: 429 }),
    () => Response.json({ error: 'private' }), () => Response.json({ result: '1' })]
  const check = createJourneyHandler(run, 1000, journeyLock(env, () => responses.shift()()))
  for (let i = 0; i < 4; i++) {
    const response = await invoke(check)
    assert.equal(response.code, 503)
    assert.ok(!JSON.stringify(response).includes('private'))
  }
  assert.equal(launches, 0)
})

test('failed browser releases after cleanup, failed unlock never replays a completed cart action', async t => {
  t.mock.method(console, 'warn', () => {})
  let launches = 0, releases = 0
  const check = createJourneyHandler(async () => {
    if (++launches === 1) throw Error('no browser')
    return success
  }, 1000, async () => async () => { if (++releases === 2) throw Error('timeout') })
  assert.equal((await invoke(check)).code, 422)
  assert.equal((await invoke(check)).code, 200)
  assert.equal(launches, 2)
  assert.equal(releases, 2)
})
