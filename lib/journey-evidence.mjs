// A cart goal needs a specific amount and a reward, not adjacent button labels.
const goalPattern = /(?:(?:\b(?:add|spend|buy)\s{1,4})?(?:US|CA|AU)?[$£€¥]?\s{0,4}\d[\d,.]{0,14}\s{0,4}(?:USD|items?|pieces?)?\s{0,4}(?:more\b(?!\s+payment)|away\b|to unlock\b)|(?:还差|再加购|再买|再加)\s{0,4}[$¥]?\s{0,4}\d[\d,.]{0,14})[^.!?。！？\n]{0,36}?(?:free shipping|free delivery|free gift|discount|免邮|免运费|赠品|折扣)/i

// A threshold message describes the drawer, never the rate at checkout.
const reachedPattern = /\bfree(?: standard)?(?: (?:US|UK|EU|CA))? shipping threshold (?:reached|met)\b|\b(?:you(?:'ve| have) )?(?:unlocked|qualified for) free shipping\b|已(?:达到|达|满足)免邮(?:门槛|条件)|已解锁免邮/i

const SIGNALS = [
  { id: 'free-shipping', name: '满额免邮', patterns: [/free shipping|free delivery/i, /spend.{0,40}(more|away).{0,30}(shipping|delivery)/i, /免邮|免运费/i] },
  { id: 'bundle', name: '套装 / 组合购买', patterns: [/bundle|make it a set|add all three|build a (box|set)|shop the set|complete the (set|look)|套装|组合购买/i] },
  { id: 'quantity-break', name: '多件折扣 / 阶梯价', patterns: [/buy (2|3|two|three).{0,30}(save|get)|quantity (break|discount)|volume discount|多件|阶梯折扣/i] },
  { id: 'subscription', name: '订阅省钱', patterns: [/subscribe.{0,40}(save|discount)|subscription|定期购|订阅省/i] },
  { id: 'product-recs', name: '商品相关推荐', patterns: [/you may also like|related products|recommended for you|complete your|猜你喜欢|相关推荐/i] },
  { id: 'frequently-bought', name: '经常一起购买', patterns: [/frequently bought together|often bought together|pairs well with|经常一起购买|搭配购买/i] },
  { id: 'cart-drawer', name: '购物车抽屉 / 加购后推荐', patterns: [/your cart|cart drawer|shopping bag|mini cart|购物车|购物袋/i] },
  { id: 'gift-threshold', name: '满额赠品', patterns: [/free gift|gift with purchase|unlock.{0,30}gift|满赠|赠品/i] },
  { id: 'cart-progress', name: '购物车进度条', patterns: [goalPattern] },
  { id: 'cart-upsell', name: '购物车一键加购', patterns: [/add this|one[- ]click add|顺手加购|一键加购/i] },
  { id: 'checkout-upsell', name: '结账页追加购买', patterns: [/add to your order|order bump|checkout offer|complete your order|结账追加/i] }
]

function snippet(source, match) {
  const text = String(source || '').replace(/\s+/g, ' ').trim()
  const index = text.search(match)
  if (index < 0) return ''
  return text.slice(Math.max(0, index - 70), Math.min(text.length, index + 180))
}

const normalize = text => (text || '').replace(/\s+/g, ' ').trim().toLowerCase()
const goalText = text => normalize(text).match(goalPattern)?.[0].trim() || ''
const amount = text => text.match(/[\d,.]+/)[0]
const template = text => text.replace(/[\d,.]+/, '#')

export function detectSignals(snapshot, step, before, acted = false) {
  const text = [snapshot.text, ...snapshot.modules, snapshot.cartDialog, snapshot.cartGoal].join('\n')
  const opened = step === '加购后' && acted && before && !before.unavailable && !before.cartDialog && !!snapshot.cartDialog
  const goal = goalText(step === '加购后' ? snapshot.cartDialog : snapshot.cartGoal)
  const previous = goalText(before?.cartGoal)
  const baseline = opened ? normalize([before.text, ...before.modules].join(' ')) : ''
  const reached = opened && !reachedPattern.test(baseline) && snapshot.cartDialog.match(reachedPattern)?.[0]
  let proof
  if (goal && opened && !baseline.includes(goal)) {
    proof = 'goal-appeared'
  } else if (step === '数量变更后' && acted && previous && goal && before.goalKey &&
      before.goalKey === snapshot.goalKey && template(previous) === template(goal) &&
      Number.parseFloat(amount(previous)) !== Number.parseFloat(amount(goal))) {
    proof = 'goal-changed'
  }

  return SIGNALS.flatMap(rule => {
    const match = rule.patterns.find(pattern => pattern.test(text))
    if (rule.id === 'cart-drawer' && opened) {
      return [{ id: rule.id, name: rule.name, step, proof: 'drawer-opened', interactionLevel: '加购后抽屉打开',
        evidence: snapshot.cartDialog.slice(0, 420), evidenceType: '购物车抽屉由隐藏变为可见', confidence: 99 }]
    }
    if (rule.id === 'free-shipping' && reached) {
      return [{ id: rule.id, name: rule.name, step, proof: 'threshold-reached', interactionLevel: '抽屉提示达到免邮门槛，实际运费待核对',
        evidence: reached, evidenceType: '购物车免邮提示', confidence: 98 }]
    }
    if (proof && (rule.id === 'cart-progress' || (rule.id === 'free-shipping' && /free shipping|free delivery|免邮|免运费/i.test(goal)))) {
      return [{ id: rule.id, name: rule.name, step, proof, interactionLevel: proof === 'goal-changed' ? '差额提示已变化' : '抽屉出现差额提示',
        evidence: proof === 'goal-changed' ? previous + ' → ' + goal : goal, evidenceType: '购物车差额提示', confidence: 98 }]
    }
    if (!match) return []
    return [{ id: rule.id, name: rule.name, step, interactionLevel: '仅见页面线索',
      evidence: snippet(text, match), evidenceType: '行为路径中的页面文案', confidence: 70 }]
  })
}

export function strongestFindings(items) {
  const grouped = new Map()
  for (const item of items) {
    const prior = grouped.get(item.id)
    if (!prior || item.proof || (!prior.proof && item.confidence > prior.confidence)) grouped.set(item.id, item)
  }
  return [...grouped.values()]
}
