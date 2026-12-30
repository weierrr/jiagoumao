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

test('partial reports only expose evidence from successful reads, even without a checkpoint', async t => {
  const {default:dns}=await import('node:dns/promises')
  const {syncBuiltinESMExports}=await import('node:module')
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'192.0.2.10',family:4}])
  syncBuiltinESMExports()
  t.after(()=>{lookup.mock.restore();syncBuiltinESMExports()})
  let blocked
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname===blocked)return new Response('private',{status:429,headers:{'Retry-After':'800'}})
    if(url.pathname==='/products.json')return Response.json({products:[{handle:'lamp',title:'Lamp',body_html:'private',variants:[{price:'25.50'}]}]})
    if(url.pathname==='/cart')return new Response('Judge.me private')
    return new Response('<main class="shopify-section">Klaviyo</main><script>Shopify.theme = {"name":"Dawn"}; Shopify.currency = {"active":"USD"};</script>')
  })
  const {default:handler}=await import('../api/analyze.mjs')
  for(const [path,stage] of [['/',null],['/products.json','catalog'],['/cart','cart'],['/products/lamp','product']]){
    blocked=path
    const result=await handler({query:{mode:'combined',url:'https://fixture.example.com'}},{
      status(code){assert.equal(code,429);return this}, json(data){return data}
    })
    assert(!result.resume&&!result.store&&!JSON.stringify(result).includes('private'))
    if(!stage){assert(!result.partial);continue}
    const p=result.partial
    assert.equal(p.stage,stage)
    assert.equal(p.theme,'Dawn')
    assert.equal(p.cartRead,stage==='product')
    assert.deepEqual(p.apps,stage==='product'?['Klaviyo','Judge.me']:['Klaviyo'])
    if(stage==='catalog'){assert(!('products' in p));continue}
    assert.equal(p.products,1)
    assert.deepEqual(p.samples,[{title:'Lamp',price:25.5}])
    assert.deepEqual(p.priceRange,{min:25.5,max:25.5})
    assert.equal(p.currency,'USD')
  }
})
