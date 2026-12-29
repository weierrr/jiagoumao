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
    assert.equal(cmd[2], '5')
    assert.equal(cmd[4], 'journey:{preview}:paused')
    assert.match(cmd[5], /^journey:\{preview\}:daily:\d{4}-\d{2}-\d{2}$/)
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
  assert.notEqual(commands[0].at(-3), commands[1].at(-3))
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

test('pause, daily limit and global capacity stop before dispatch and do not replay', async () => {
  let runs = 0
  const run = async () => { runs++; return success }
  const off = journeyLock({ JOURNEY_DISABLED: '1' }, () => assert.fail('no Redis when disabled'))
  assert.equal((await invoke(createJourneyHandler(run, 1000, off))).code, 503)
  for (const [result, reason, status] of [[-2, 'paused', 503], [-3, 'daily', 429], [-1, 'capacity', 429]]) {
    const lock = journeyLock(env, async () => Response.json({ result }))
    const response = await invoke(createJourneyHandler(run, 1000, lock))
    assert.equal(response.code, status)
    assert.equal(response.headers['x-journey-busy'], reason)
    if (reason === 'daily') assert.ok(Number(response.headers['retry-after']) > 0 && Number(response.headers['retry-after']) <= 86400)
  }
  assert.equal(runs, 0)
})

test('invalid quota and unconfigured production cannot start an unmetered browser', async () => {
  for (const opts of [{ NODE_ENV: 'production' }, { ...env, JOURNEY_DAILY_LIMIT: '0' }, { ...env, JOURNEY_DAILY_LIMIT: 'x' }]) {
    await assert.rejects(journeyLock(opts, () => assert.fail('invalid config'))(['a.example']), /Lock unavailable/)
  }
})

test('sample cost counts distinct URLs, even on one store, and includes failed attempts', async () => {
  const commands = []
  const lock = journeyLock({ ...env, JOURNEY_DAILY_LIMIT: '7' }, async (_, request) => {
    commands.push(JSON.parse(request.body))
    return Response.json({ result: 1 })
  })
  const handler = createJourneyHandler(async () => { throw Error('unavailable') }, 1000, lock)
  const reply = await invoke(handler, [lamp, lamp, lamp+'2', lamp+'3'].join('|'))
  assert.equal(reply.code, 422)
  assert.equal(commands.length, 2)
  assert.equal(commands[0][2], '5')
  assert.deepEqual(commands[0].slice(-2), ['3','7'])
})

test('production requires scoped credentials and explicit budget, no mixed scopes', async () => {
  const prod = {
    VERCEL_ENV: 'production', JOURNEY_PRODUCTION_REDIS_URL: 'https://production.upstash.io',
    JOURNEY_PRODUCTION_REDIS_TOKEN: 'offline', JOURNEY_DAILY_LIMIT: '1'
  }
  const offline = () => assert.fail('unexpected network')
  for (const config of [{ ...env, VERCEL_ENV: 'production' }, { ...env, ...prod },
    { ...prod, ...env }, { ...prod, VERCEL_ENV: undefined, VERCEL: '1' },
    { ...env, VERCEL_ENV: undefined, NODE_ENV: 'production' }]) {
    assert.equal(await journeyLock(config, offline)(['a.example']), 'paused')
  }
  for (const key of ['JOURNEY_PRODUCTION_REDIS_URL','JOURNEY_PRODUCTION_REDIS_TOKEN','JOURNEY_DAILY_LIMIT']) {
    await assert.rejects(journeyLock({ ...prod, [key]: undefined }, offline)(['a.example']), /Lock unavailable/)
  }
  const commands = []
  const acquire = journeyLock(prod, async (_, options) => {
    commands.push(JSON.parse(options.body))
    return Response.json({ result: 1 })
  })
  await (await acquire(['a.example']))()
  assert.equal(commands[0][2], '6')
  assert.equal(commands[0][8], 'journey:{production}:approved-host')
  assert.equal(commands[0].at(-1), 'production.upstash.io')
  assert.equal(commands[1][2], '5')
  assert.deepEqual(commands[1].slice(3,8), commands[0].slice(3,8))
})
