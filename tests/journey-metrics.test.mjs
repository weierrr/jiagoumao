import test from 'node:test'
import assert from 'node:assert/strict'
import { cpuTicks, sampleTree } from '../lib/journey-metrics.mjs'

test('CPU ticks include reaped children even for spaced process names', () => {
  assert.equal(cpuTicks('1 (node ) runner) S 1 2 3 4 5 6 7 8 9 10 30 40 50 60 99'), 180)
  assert.throws(() => cpuTicks('1 (missing) S'))
})

test('RSS counts each descendant once and rejects missing samples', () => {
  const files = {
    '1/status': 'VmRSS:   123 kB', '1/task/1/children': '2 3 ',
    '2/status': 'VmRSS: 20 kB', '2/task/2/children': '3',
    '3/status': 'VmRSS: 30 kB', '3/task/3/children': ''
  }
  assert.equal(sampleTree(1, key => files[key]), 173)
  assert.throws(() => sampleTree(1, () => 'unavailable'))
})
