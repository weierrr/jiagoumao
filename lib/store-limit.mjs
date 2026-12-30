// Only pass fixed signal identifiers across the API. Never include upstream HTML.
export class StoreLimit extends Error {
  constructor(response) {
    super('店铺暂时限制了访问频率，请稍后再试。')
    const value = response.headers.get('retry-after')?.trim() || ''
    const seconds = /^\d+$/.test(value) ? Number(value)
      : / GMT$/.test(value) ? Math.ceil((Date.parse(value) - Date.now()) / 1000) : NaN
    this.retryAfter = Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8640000000000 ? seconds : 60
    this.data = { error: this.message, reason: 'store_limit', retryAfter: this.retryAfter }
  }

  catalog(text) {
    const signals = [
      ['shipping', /free shipping|免邮|包邮/i],
      ['bundle', /\bbundles?\b|套装|组合购买/i],
      ['gift', /free gift|赠品|满赠/i]
    ]
    this.data.homeSignals = signals.filter(([, pattern]) => pattern.test(text)).map(([id]) => id)
    return this
  }
}

// Optional pages may be absent. A rate limit must stop the entire scan.
export function optionalPage(error) {
  if (error instanceof StoreLimit) throw error
  return { body: '' }
}
