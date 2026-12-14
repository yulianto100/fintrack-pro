const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Database, load, userId, request } = require('./route-fixture.cjs')

const p = (suffix) => `users/${userId}/${suffix}`

function fixture() {
  return new Database({
    profile: { id: userId },
    portfolio: {
      currencies: {
        usd: {
          id: 'usd', userId, currency: 'USD', amount: 100, avgRate: 18000,
          buyDate: '2026-01-10', notes: '', createdAt: '2026-01-10T00:00:00Z', updatedAt: '2026-01-10T00:00:00Z',
        },
        eur: {
          id: 'eur', userId, currency: 'EUR', amount: 50, avgRate: 19500,
          buyDate: '2026-02-10', notes: '', createdAt: '2026-02-10T00:00:00Z', updatedAt: '2026-02-10T00:00:00Z',
        },
      },
    },
  })
}

const api = (db, extra = {}) => load('app/api/portfolio/currencies/route.ts', db, extra)

test('GET returns only the signed-in user holdings, sorted by currency', async () => {
  const db = fixture()
  const res = await api(db).GET()
  assert.equal(res.status, 200)
  assert.equal(res.data.success, true)
  assert.deepEqual(res.data.data.map((row) => row.id), ['eur', 'usd'])
})

test('POST rejects unsupported currency, non-positive amounts, invalid dates and long notes', async () => {
  const cases = [
    { currency: 'XYZ', amount: '1', avgRate: '18000' },
    { currency: 'USD', amount: '0', avgRate: '18000' },
    { currency: 'USD', amount: '1', avgRate: '-1' },
    { currency: 'USD', amount: '1', avgRate: '18000', buyDate: '2026-02-31' },
    { currency: 'USD', amount: '1', avgRate: '18000', notes: 'x'.repeat(301) },
  ]
  for (const body of cases) {
    const db = fixture()
    const before = JSON.stringify(db.data)
    const res = await api(db).POST(request(body))
    assert.equal(res.status, 400)
    assert.equal(res.data.success, false)
    assert.equal(JSON.stringify(db.data), before)
  }
})

test('POST and PATCH reject an empty JSON body as a 400', async () => {
  const db = fixture()
  assert.equal((await api(db).POST(request(null))).status, 400)
  assert.equal((await api(db).PATCH(request(null))).status, 400)
  assert.equal(Object.keys(db.get(p('portfolio/currencies'))).length, 2)
})

test('POST accepts a holding without buyDate or notes and never writes undefined', async () => {
  const db = fixture()
  const res = await api(db).POST(request({ currency: 'AUD', amount: '10', avgRate: '10000' }))
  assert.equal(res.status, 201)
  assert.equal(res.data.data.buyDate, '')
  assert.equal(res.data.data.notes, '')
  const stored = Object.values(db.get(p('portfolio/currencies'))).find((row) => row.currency === 'AUD')
  assert.ok(stored)
  assert.deepEqual(Object.values(stored).some((value) => value === undefined), false)
})

test('POST stores a holding and replays the same requestId without duplicating it', async () => {
  const db = fixture()
  const body = {
    currency: 'SGD', amount: '250.5', avgRate: '14200',
    buyDate: '2026-03-01', notes: 'tabungan', requestId: 'intent-sgd-1',
  }
  const first = await api(db).POST(request(body))
  assert.equal(first.status, 201)
  assert.equal(first.data.data.currency, 'SGD')
  assert.equal(first.data.data.amount, 250.5)
  assert.equal(first.data.data.avgRate, 14200)
  assert.equal(first.data.data.userId, userId)
  const rows = db.get(p('portfolio/currencies'))
  assert.equal(Object.keys(rows).length, 3)
  const stored = Object.values(rows).find((row) => row.currency === 'SGD')
  assert.ok(stored)

  const second = await api(db).POST(request(body))
  assert.equal(second.status, 201)
  assert.equal(JSON.stringify(second.data.data), JSON.stringify(first.data.data))
  assert.equal(Object.keys(db.get(p('portfolio/currencies'))).length, 3)
})

test('PATCH whitelists fields, validates the merged holding and updates updatedAt', async () => {
  const db = fixture()
  const res = await api(db).PATCH(request({
    id: 'usd', amount: '125', avgRate: '18150', notes: 'top up',
    // Attempts to overwrite server-owned fields must be ignored.
    userId: 'someone-else', createdAt: '1999-01-01T00:00:00Z',
  }))
  assert.equal(res.status, 200)
  const stored = db.get(p('portfolio/currencies/usd'))
  assert.equal(stored.amount, 125)
  assert.equal(stored.avgRate, 18150)
  assert.equal(stored.notes, 'top up')
  assert.equal(stored.userId, userId)
  assert.notEqual(stored.createdAt, '1999-01-01T00:00:00Z')
  assert.notEqual(stored.updatedAt, '2026-01-10T00:00:00Z')

  const invalid = await api(db).PATCH(request({ id: 'usd', avgRate: '0' }))
  assert.equal(invalid.status, 400)
  const missing = await api(db).PATCH(request({ id: 'missing', amount: '1' }))
  assert.equal(missing.status, 404)
  const badId = await api(db).PATCH(request({ id: '../usd', amount: '1' }))
  assert.equal(badId.status, 400)
})

test('DELETE removes only the selected holding and rejects traversal ids', async () => {
  const db = fixture()
  const del = (url) => ({ ...request({}), url })
  const res = await api(db).DELETE(del('https://fixture.invalid/api/portfolio/currencies?id=eur'))
  assert.equal(res.status, 200)
  assert.equal(db.get(p('portfolio/currencies/eur')), undefined)
  assert.ok(db.get(p('portfolio/currencies/usd')))

  const bad = await api(db).DELETE(del('https://fixture.invalid/api/portfolio/currencies?id=../usd'))
  assert.equal(bad.status, 400)
  const missing = await api(db).DELETE(del('https://fixture.invalid/api/portfolio/currencies?id=missing'))
  assert.equal(missing.status, 404)
})

test('every method requires an authenticated owner', async () => {
  const db = fixture()
  const anonymous = { 'next-auth': { getServerSession: async () => null } }
  const client = api(db, anonymous)
  assert.equal((await client.GET()).status, 401)
  assert.equal((await client.POST(request({ currency: 'USD', amount: '1', avgRate: '18000' }))).status, 401)
  assert.equal((await client.PATCH(request({ id: 'usd', amount: '2' }))).status, 401)
  assert.equal((await client.DELETE({ ...request({}), url: 'https://fixture.invalid/api/portfolio/currencies?id=usd' })).status, 401)
  assert.equal(Object.keys(db.get(p('portfolio/currencies'))).length, 2)
})

test('fx helpers convert, compute P&L and reject invalid input', () => {
  const fx = load('lib/fx.ts', fixture())
  const metrics = fx.computeCurrencyMetrics(100, 18000, 18500)
  assert.equal(metrics.hasRate, true)
  assert.equal(metrics.costBasis, 1_800_000)
  assert.equal(metrics.currentValue, 1_850_000)
  assert.equal(metrics.profitLoss, 50_000)
  assert.ok(Math.abs(metrics.profitLossPercent - 2.7777777777777777) < 1e-9)

  const noRate = fx.computeCurrencyMetrics(100, 18000, undefined)
  assert.equal(noRate.hasRate, false)
  assert.equal(noRate.currentValue, 0)
  assert.equal(noRate.profitLoss, -1_800_000)

  assert.equal(fx.isCurrencyCode('USD'), true)
  assert.equal(fx.isCurrencyCode('XYZ'), false)
  assert.equal(fx.validateCurrencyHoldingInput({ currency: 'JPY', amount: '1000', avgRate: '114.5', buyDate: '2026-12-01' }).ok, true)
  assert.equal(fx.validateCurrencyHoldingInput({ currency: 'JPY', amount: '-1', avgRate: '114.5' }).ok, false)
  const rate = fx.normalizeFxRate('USD', 18400, 100, 0.55, 'zpi')
  assert.equal(rate.previousRate, 18300)
  assert.equal(rate.changePercent, 0.55)

  // Firebase Admin rejects undefined inside set/update payloads.
  const minimal = fx.validateCurrencyHoldingInput({ currency: 'USD', amount: '10', avgRate: '18000' })
  assert.equal(minimal.ok, true)
  assert.equal(minimal.value.buyDate, '')
  assert.equal(minimal.value.notes, '')
  assert.equal(Object.values(minimal.value).some((value) => value === undefined), false)
})
