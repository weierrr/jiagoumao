import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {syncBuiltinESMExports} from 'node:module'
import handler from '../api/analyze.mjs'

test('checkup preserves full store evidence, including late source-only matches', async t => {
  const lookup = t.mock.method(dns, 'lookup', async () => [{address:'192.0.2.10', family:4}])
  syncBuiltinESMExports()
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports() })
  let html
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.hostname, 'fixture.example.com')
    if (url.pathname === '/products.json') return Response.json({products:[
      {id:1, handle:'lamp', title:'Lamp', body_html:'<p>Original description</p>', variants:[{price:'29'}]}
    ]})
    if (url.pathname === '/') return new Response('<main class="shopify-section">Free shipping</main>')
    return new Response(url.pathname === '/cart' ? 'Checkout' : html)
  })
  async function run(view) {
    const data = await handler({query:{mode:'combined',url:'https://fixture.example.com',view}}, {
      status(code){ assert.equal(code,200); return this },
      json(body){ return body }
    })
    delete data.store.profile.scannedAt
    return data
  }
  for (const source of [
    '', 'ReWaRd review customer say', 'SPEND $29 more 2 for 1 post-purchase one click add',
    'KLAVIYO judge.me looxReviews connect.facebook.net/path/fbevents TikTok.com',
    '免费退换 赠品 会员价 库存紧张 补货提醒 套装', 'only 4 left find your match routine',
    'Reward customer say find your perfect', 'Gift wrap 赠品 gift wrap', 'gift wrap free returns', 'buy more buy more', 'guarantee save 12%'
  ]) {
    html = '<p>Add to cart</p><script>' + '不同商品abc19 '.repeat(2000) + source + '</script>'
    const full = await run(undefined)
    const compact = await run('checkup')
    assert.equal(full.products[0].description, 'Original description')
    assert.deepEqual(Object.keys(compact), ['store'])
    assert.deepEqual(compact.store, full.store, source)
    assert.equal(compact.store.upsell.strategies.length,28)
    assert.equal(compact.store.conversion.rules.length,12)
  }
})
