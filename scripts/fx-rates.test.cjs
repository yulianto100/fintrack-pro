const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Database, load, userId } = require('./route-fixture.cjs')

function cacheMock(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getServerCache: (key) => (store.has(key) ? store.get(key) : null),
    setServerCache: (key, value) => { store.set(key, value) },
    clearCache: (key) => { key ? store.delete(key) : store.clear() },
    __store: store,
  }
}

function symbolOf(url) {
  return decodeURIComponent(String(url).split('/chart/')[1].split('?')[0])
}

function yahoo(price, previousClose, time = 1_700_000_000) {
  return {
    ok: true,
    json: async () => ({
      chart: { result: [{ meta: { regularMarketPrice: price, previousClose, regularMarketTime: time } }] },
    }),
  }
}

function loadFx({ session = { user: { id: userId } }, limited = false, cache = cacheMock(), fetchImpl } = {}) {
  return load('app/api/prices/fx/route.ts', new Database({}), {
    'next-auth': { getServerSession: async () => session },
    '@/lib/auth': { authOptions: {} },
    '@/lib/rate-limit': { consumeRateLimit: async () => !limited, requestIp: () => '192.0.2.1' },
    '@/lib/cache': cache,
    '@/lib/zpi': { getZpiClient: () => null },
  }, { fetch: fetchImpl || (async () => yahoo(18_400, 18_300)) })
}

test('fx route serves all six Yahoo quotes and caches the response', async () => {
  let calls = 0
  const cache = cacheMock()
  const client = loadFx({
    cache,
    fetchImpl: async (url) => {
      calls++
      const symbol = symbolOf(url)
      assert.ok(symbol.endsWith('=X'), `unexpected symbol ${symbol}`)
      return yahoo(18_400, 18_300)
    },
  })

  const first = await client.GET()
  assert.equal(first.status, 200)
  assert.equal(first.data.success, true)
  assert.equal(calls, 6)
  assert.deepEqual(Object.keys(first.data.data).sort(), ['AUD', 'EUR', 'GBP', 'JPY', 'SGD', 'USD'])
  for (const rate of Object.values(first.data.data)) {
    assert.equal(rate.rate, 18_400)
    assert.equal(rate.source, 'yahoo')
    assert.equal(rate.isStale, undefined)
  }
  assert.equal(first.data.meta.provider, 'yahoo')
  assert.equal(first.data.meta.isLive, true)
  assert.equal(first.data.cached, false)

  const second = await client.GET()
  assert.equal(second.status, 200)
  assert.equal(second.data.cached, true)
  assert.equal(calls, 6)
})

test('fx route falls back to the last known rate and marks it stale', async () => {
  const lastKnown = {
    USD: {
      currency: 'USD', rate: 18_100, change: 0, changePercent: 0,
      updatedAt: '2026-01-01T00:00:00.000Z', source: 'yahoo',
    },
  }
  const cache = cacheMock({ fx_rates_v1_last: lastKnown })
  let usdCalls = 0
  const client = loadFx({
    cache,
    fetchImpl: async (url) => {
      if (symbolOf(url) === 'IDR=X') {
        usdCalls++
        return { ok: false, json: async () => ({}) }
      }
      return yahoo(18_400, 18_300)
    },
  })

  const res = await client.GET()
  assert.equal(res.status, 200)
  assert.equal(usdCalls, 1)
  assert.equal(res.data.data.USD.rate, 18_100)
  assert.equal(res.data.data.USD.isStale, true)
  assert.equal(res.data.data.USD.source, 'last-known')
  assert.equal(JSON.stringify(res.data.meta.stale), '["USD"]')
  assert.equal(res.data.meta.isLive, false)
  assert.equal(res.data.data.SGD.source, 'yahoo')
})

test('fx route keeps prior last-known rates when a later refresh is partial', async () => {
  const cache = cacheMock()
  let round = 0
  const client = loadFx({
    cache,
    fetchImpl: async (url) => {
      const symbol = symbolOf(url)
      // Round 1: only USD succeeds. Round 2: USD fails, the rest succeed.
      if (round === 0) {
        return symbol === 'IDR=X'
          ? yahoo(18_000, 17_900)
          : { ok: false, json: async () => ({}) }
      }
      return symbol === 'IDR=X'
        ? { ok: false, json: async () => ({}) }
        : yahoo(19_000, 18_900)
    },
  })

  const first = await client.GET()
  assert.equal(first.status, 200)
  assert.equal(first.data.data.USD.rate, 18_000)
  assert.equal(cache.__store.get('fx_rates_v1_last').USD.rate, 18_000)

  round = 1
  // Expire the per-rate and response caches without dropping last-known.
  for (const key of [...cache.__store.keys()]) {
    if (key !== 'fx_rates_v1_last') cache.__store.delete(key)
  }
  const second = await client.GET()
  assert.equal(second.status, 200)
  assert.equal(second.data.data.USD.rate, 18_000)
  assert.equal(second.data.data.USD.isStale, true)
  assert.equal(second.data.data.EUR.source, 'yahoo')
})

test('fx route returns 503 when every provider fails and no last-known exists', async () => {
  const client = loadFx({
    fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
  })
  const res = await client.GET()
  assert.equal(res.status, 503)
  assert.equal(res.data.success, false)
})

test('fx route rejects anonymous users and rate-limited users without fetching', async () => {
  let calls = 0
  const anonymous = loadFx({
    session: null,
    fetchImpl: async () => { calls++; return yahoo(18_400, 18_300) },
  })
  assert.equal((await anonymous.GET()).status, 401)

  const limited = loadFx({
    limited: true,
    fetchImpl: async () => { calls++; return yahoo(18_400, 18_300) },
  })
  assert.equal((await limited.GET()).status, 429)
  assert.equal(calls, 0)
})
