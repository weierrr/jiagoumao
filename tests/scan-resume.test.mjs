import assert from 'node:assert/strict'
import test from 'node:test'
import {resumableScan} from '../lib/scan-resume.mjs'
import {StoreLimit} from '../lib/store-limit.mjs'

test('manual continuation waits, isolates stores and sessions, consumes once, expires from first read', async t => {
  let now=1000
  t.mock.method(Date,'now',()=>now)
  const calls=[]
  let stop=2
  const run=(id,shop='a')=>resumableScan(shop,id,async (url,read)=>{
    for(let i=0;i<4;i++)await read(url+i)
    return 'done'
  },async url=>{
    calls.push(url)
    if(url==='a'+stop)throw new StoreLimit(new Response(null,{status:429}))
    return {body:'private'}
  })
  const [,first]=await run()
  const [,other]=await run()
  assert.notEqual(first.resume,other.resume)
  assert(!JSON.stringify(first).includes('private'))
  assert.equal(first.completed,2)
  calls.length=0
  now+=15000
  assert.equal((await run(first.resume))[1].retryAfter,45)
  assert.equal((await run(first.resume,'b'))[0],409)
  assert.equal((await run('unknown'))[0],409)
  assert.deepEqual(calls,[])
  now+=45000
  stop=3
  const [,next]=await run(first.resume)
  assert.equal(next.completed,3)
  assert.notEqual(next.resume,first.resume)
  assert.equal((await run(first.resume))[0],409)
  assert.deepEqual(calls,['a2','a3'])
  now+=60000
  stop=-1
  const results=await Promise.all([run(next.resume),run(next.resume)])
  assert.deepEqual(results.map(r=>r[0]),[200,409])
  assert.deepEqual(calls,['a2','a3','a3'])
  now+=480000
  assert.equal((await run(other.resume))[0],409)
  assert.equal(calls.length,3)
})
