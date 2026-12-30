import assert from 'node:assert/strict'
import test from 'node:test'
import { StoreLimit, optionalPage } from '../lib/store-limit.mjs'

test('store wait accepts seconds and HTTP dates, defaults to 60s without usable guidance', t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 0, 1))
  for (const [value, expected] of [['37',37],['Thu, 01 Jan 2026 00:01:10 GMT',70],['-1',60],['',60],['0',60],['oops',60]]) {
    const error = new StoreLimit(new Response(null, {status:429,headers:{'retry-after':value}}))
    assert.equal(error.retryAfter,expected)
    assert.throws(()=>optionalPage(error), StoreLimit)
    assert.deepEqual(error.catalog('private: free gift & free shipping').data.homeSignals,['shipping','gift'])
    assert(!JSON.stringify(error.data).includes('private'))
  }
  assert.equal(optionalPage(new Error()).body,'')
})

test('both analysis entry points stop at the catalog and keep homepage hints', async t => {
  const {default:dns}=await import('node:dns/promises')
  const {syncBuiltinESMExports}=await import('node:module')
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'192.0.2.10',family:4}])
  syncBuiltinESMExports()
  t.after(()=>{lookup.mock.restore();syncBuiltinESMExports()})
  const paths=[]
  t.mock.method(globalThis,'fetch',async url=>{
    paths.push(url.pathname)
    if(url.pathname==='/')return new Response('<main class="shopify-section">Free shipping</main><script>free gift</script>')
    return new Response('private',{status:429,headers:{'Retry-After':'65'}})
  })
  const {default:handler}=await import('../api/analyze.mjs')
  const {analyzeShopify}=await import('../server.mjs')
  const url='https://fixture.example.com'
  await handler({query:{url}},{
    setHeader(key,value){assert.equal(key,'Retry-After');assert.equal(value,'65')},
    status(code){this.code=code;return this},
    json(body){assert.equal(this.code,429,body.error);assert.deepEqual(body.homeSignals,['shipping']);assert.equal(body.retryAfter,65)}
  })
  await assert.rejects(analyzeShopify(url),err=>err instanceof StoreLimit&&err.retryAfter===65&&err.data.homeSignals.join()==='shipping')
  assert.deepEqual(paths,['/','/products.json','/','/products.json'])
})
