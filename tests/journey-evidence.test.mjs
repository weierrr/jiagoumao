import test from 'node:test'
import assert from 'node:assert/strict'
import { detectSignals, strongestFindings } from '../lib/journey-evidence.mjs'

const snapshot = (text, cartDialog = '', cartGoal = '') => ({ text, modules: [], cartDialog, cartGoal, goalKey: 'cart-shipping' })
const find = (items, id) => items.find(item => item.id === id)
const shipping = 'Free shipping on US orders $70+'
const controls = 'Add to cart More payment options Shipping & delivery'

test('adjacent controls and a static banner are not evidence of a trigger', () => {
  const before = snapshot(shipping)
  const after = snapshot('Added ' + shipping + ' ' + controls, 'Your cart 1 ' + shipping)
  const items = detectSignals(after, '加购后', before, true)
  assert.equal(find(items, 'cart-progress'), undefined)
  assert.equal(find(items, 'free-shipping').proof, undefined)
  assert.equal(find(items, 'cart-drawer').proof, 'drawer-opened')
  assert.equal(find(detectSignals(after, '加购后', after, true), 'cart-drawer').proof, undefined)
  assert.equal(find(detectSignals(after, '加购后', before, false), 'cart-drawer').proof, undefined)
  assert.equal(find(detectSignals(snapshot('Your cart'), '加购后', before, true), 'cart-drawer').proof, undefined)
})

test('only a new cart-specific goal is evidence, and later generic matches do not replace it', () => {
  for (const goal of ['Spend $12.50 more for free shipping', 'Add 2 more items to unlock free shipping', '还差 5 元免邮', '$10 away from free shipping']) {
    const drawer = snapshot(controls, 'Your cart ' + goal)
    const items = detectSignals(drawer, '加购后', snapshot(shipping), true)
    const combined = strongestFindings([...items, ...detectSignals(snapshot(shipping), '结账入口')])
    assert.equal(find(combined, 'cart-progress').proof, 'goal-appeared', goal)
    assert.equal(find(combined, 'free-shipping').proof, 'goal-appeared', goal)
    assert.equal(find(detectSignals(drawer, '加购后', snapshot(goal), true), 'free-shipping').proof, undefined)
  }
  const gift = detectSignals(snapshot('', 'Add $5 to unlock a free gift'), '加购后', snapshot(''), true)
  assert.equal(find(gift, 'cart-progress').proof, 'goal-appeared')
  assert.equal(find(gift, 'free-shipping'), undefined)
})

test('a quantity change must change the observed cart goal, not just totals or recommendations', () => {
  const cart = (total, goal) => snapshot(total + ' You may also like ' + shipping, '', goal)
  const before = cart('$30', '再买 2 件免邮')
  const after = cart('$60', '再买 1 件免邮')
  const items = detectSignals(after, '数量变更后', before, true)
  assert.equal(find(items, 'free-shipping').proof, 'goal-changed')
  assert.equal(find(items, 'product-recs').proof, undefined)
  assert.ok(detectSignals(after, '数量变更后', { ...before, goalKey: 'different' }, true).every(item => !item.proof))
  for (const [old, changed] of [[cart('$30', '再买 1 件免邮'), true], [before, false], [cart('$30', ''), true], [cart('$30', '还差 2 元免邮'), true]]) {
    assert.ok(detectSignals(after, '数量变更后', old, changed).every(item => !item.proof))
  }
})

test('rendered cart dialog and goal require a visible transition', { skip: !process.env.CHROME_EXECUTABLE_PATH }, async () => {
  const { pageSnapshot } = await import('../lib/journey.mjs')
  const { default: puppeteer } = await import('puppeteer-core')
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_EXECUTABLE_PATH, headless: true })
  try {
    const page = await browser.newPage()
    await page.setOfflineMode(true)
    await page.setContent(`<p>${shipping}</p><button>Add to cart</button><button>More payment options</button>
      <dialog>Cart <span data-cart-progress>Spend $12 more for free shipping</span></dialog>`)
    const before = await pageSnapshot(page, 'drawer')
    await page.evaluate(() => document.querySelector('dialog').showModal())
    const after = await pageSnapshot(page, 'drawer')
    assert.equal(find(detectSignals(after, '加购后', before, true), 'cart-drawer').proof, 'drawer-opened')
    assert.ok(detectSignals(after, '加购后', { ...before, unavailable: true }, true).every(item => !item.proof))
    const cart = await pageSnapshot(page, 'cart')
    await page.evaluate(() => { document.querySelector('span').textContent = 'Spend $3 more for free shipping' })
    const changed = await pageSnapshot(page, 'cart')
    assert.equal(find(detectSignals(changed, '数量变更后', cart, true), 'free-shipping').proof, 'goal-changed')
  } finally {
    await browser.close()
  }
})

test('a new drawer confirmation is distinct from the generic banner and the final shipping rate', () => {
  for (const message of ['Free standard US shipping threshold reached', '已达到免邮门槛']) {
    const after = snapshot(shipping, 'Cart 1 ' + shipping + ' ' + message)
    const items = detectSignals(after, '加购后', snapshot(shipping), true)
    const hint = find(items, 'free-shipping')
    assert.equal(hint.proof, 'threshold-reached')
    assert.equal(hint.evidence, message)
    assert.match(hint.interactionLevel, /实际运费待核对/)
    assert.equal(find(items, 'cart-progress'), undefined)
    assert.equal(find(detectSignals(after, '加购后', snapshot(message), true), 'free-shipping').proof, undefined)
    assert.equal(find(detectSignals(after, '加购后', snapshot(shipping), false), 'free-shipping').proof, undefined)
  }
})
