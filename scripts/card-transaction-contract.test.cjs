const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Database, load, userId, request, params } = require('./route-fixture.cjs');
const p = rel => `users/${userId}/${rel}`;
const base = (id, type, amount, extra = {}) => ({ id, userId, type, amount, date: '2026-12-03', wallet: 'cash', categoryId: 'food', ...extra });
function fixture() {
  const db = new Database({ auth: { passwordHash: 'unchanged' }, profile: { id: userId }, locks: {},
    transactions: { fund: base('fund', 'income', 100), pay: base('pay', 'transfer', 80, { creditCardId: 'card', paymentMethod: 'wallet', categoryId: 'credit_card_payment', tags: ['credit_card_payment', 'cc_card'] }), ordinary: base('ordinary', 'income', 1) },
    creditCards: { card: { id: 'card', userId, used: 20, limit: 100 }, otherCard: { id: 'otherCard', userId, used: 60, limit: 100 } },
    categories: { food: { id: 'food', userId, name: 'Food', type: 'expense', icon: 'x' }, credit_card_payment: { id: 'credit_card_payment', name: 'Payment' } },
  });
  db.data.users.other = { transactions: { keep: { amount: 999 } } };
  return db;
}
const route = (file, db) => load(file, db, { '@/lib/financial-lock': load('lib/financial-lock.ts', db) });
function unchanged(db, before) { assert.equal(JSON.stringify(db.data.users), before); }

for (const type of ['credit_expense', 'loan_given', 'loan_repayment', 'loan_writeoff']) test(`generic POST refuses internal ${type} without financial writes`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/route.ts', db).POST(request({ type, amount: 5, wallet: 'cash', creditCardId: 'card', categoryId: 'food', date: '2026-12-03' }));
  assert.equal(result.status, 400); unchanged(db, before);
});

for (const extra of [
  { type: 'income', paymentMethod: 'credit_card', creditCardId: 'card' },
  { type: 'transfer', paymentMethod: 'credit_card', creditCardId: 'card' },
  { type: 'income', creditCardId: 'card' },
  { type: 'transfer', creditCardId: 'card', categoryId: 'credit_card_payment' },
  { type: 'expense', categoryId: 'credit_card_payment' },
  { type: 'expense', tags: ['credit_card_payment'], creditCardId: 'card' },
  { type: 'expense', tags: ['cc_card'], creditCardId: 'card' },
]) test(`generic POST rejects card-payment spoof ${JSON.stringify(extra)}`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/route.ts', db).POST(request({ type: 'expense', amount: 5, wallet: 'cash', categoryId: 'food', date: '2026-12-03', ...extra }));
  assert.equal(result.status, 400); unchanged(db, before);
});

for (const patch of [
  { type: 'income' }, { type: 'expense' }, { type: 'credit_expense' },
  { paymentMethod: 'credit_card', type: 'expense', creditCardId: 'card' },
  { toWallet: 'bank' }, { toWalletAccountId: 'bank' }, { creditCardId: null },
]) test(`card payment PATCH cannot change payment semantics ${JSON.stringify(patch)}`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request(patch), params('pay'));
  assert.equal(result.status, 400); unchanged(db, before);
});

for (const patch of [ { type: 'credit_expense' }, { paymentMethod: 'credit_card', creditCardId: 'card' },
  { categoryId: 'credit_card_payment', creditCardId: 'card' }, { tags: ['credit_card_payment'], creditCardId: 'card' }, { tags: ['cc_card'] }, { creditCardId: 'card' } ]) {
  test(`ordinary PATCH cannot forge a card payment or uncharged purchase ${JSON.stringify(patch)}`, async () => {
    const db = fixture(); const before = JSON.stringify(db.data.users);
    const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request(patch), params('ordinary'));
    assert.equal(result.status, 400); unchanged(db, before);
  });
}

for (const row of [
  { type: 'transfer', categoryId: 'credit_card_payment' },
  { type: 'expense', tags: ['credit_card_payment'] }, { type: 'expense', tags: ['cc_card'] },
]) test(`limited JSON import refuses card-payment marker ${JSON.stringify(row)}`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/route.ts', db).PUT(request({ transactions: [{ amount: 5, wallet: 'cash', date: '2026-12-03', ...row }] }));
  assert.equal(result.status, 400); unchanged(db, before);
});

for (const type of ['credit_expense', 'loan_given', 'loan_repayment']) test(`CSV import rejects internal ${type}`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/import/route.ts', db).POST(request({ rows: [{ date: '2026-12-03', amount: 5, wallet: 'cash', description: 'Fixture', type }], fileName: 'fixture.csv' }));
  assert.equal(result.status, 400); unchanged(db, before);
});

test('bulk recategorization cannot mint or erase card-payment identity', async () => {
  const db = fixture(); const handler = route('app/api/transactions/bulk/route.ts', db);
  const before = JSON.stringify(db.data.users);
  assert.equal((await handler.PATCH(request({ ids: ['ordinary'], categoryId: 'credit_card_payment' }))).status, 400);
  unchanged(db, before);
  delete db.data.users[userId].transactions.pay.tags;
  const protectedBefore = JSON.stringify(db.data.users);
  const result = await handler.PATCH(request({ ids: ['pay'], categoryId: 'food' }));
  assert.equal(result.status, 200); assert.equal(result.data.data.updated, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(result.data.data.failed)), ['pay']); unchanged(db, protectedBefore);
});

for (const patch of [{ amount: 101 }, { creditCardId: 'otherCard', amount: 61 }, { creditCardId: 'missing' }]) test(`payment edit requires existing card and sufficient repayable debt ${JSON.stringify(patch)}`, async () => {
  const db = fixture(); db.data.users[userId].transactions.fund.amount = 1000;
  const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request(patch), params('pay'));
  assert.equal(result.status, 400); unchanged(db, before);
});

test('valid payment amount and card moves adjust wallet and both debts once', async () => {
  const db = fixture(); const handler = route('app/api/transactions/[id]/route.ts', db);
  const { calculateWalletBalance } = load('lib/wallet-balance.ts', db);
  const first = await handler.PATCH(request({ type: 'transfer', paymentMethod: 'wallet', amount: 50, categoryId: 'credit_card_payment', tags: ['credit_card_payment', 'cc_card'] }), params('pay'));
  assert.equal(first.status, 200); assert.equal(db.get(p('creditCards/card/used')), 50);
  assert.equal(calculateWalletBalance(Object.values(db.get(p('transactions'))), 'cash'), 51);
  const moved = await handler.PATCH(request({ creditCardId: 'otherCard', amount: 30 }), params('pay'));
  assert.equal(moved.status, 200); assert.equal(db.get(p('creditCards/card/used')), 100); assert.equal(db.get(p('creditCards/otherCard/used')), 30);
  assert.equal(db.get(p('transactions/pay/creditCardId')), 'otherCard'); assert.equal(db.get(p('transactions/pay/type')), 'transfer');
  assert.equal(calculateWalletBalance(Object.values(db.get(p('transactions'))), 'cash'), 71);
});

test('valid card purchase is charged, replayed once, edited partially and converted to wallet', async () => {
  const db = fixture(); const create = route('app/api/transactions/route.ts', db);
  const input = { type: 'expense', paymentMethod: 'credit_card', creditCardId: 'card', amount: 10, date: '2026-12-03', categoryId: 'food', requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' };
  const first = await create.POST(request(input)); assert.equal(first.status, 201); assert.equal(first.data.data.type, 'credit_expense'); assert.equal(db.get(p('creditCards/card/used')), 30);
  assert.equal((await create.POST(request(input))).status, 201); assert.equal(db.get(p('creditCards/card/used')), 30);
  const edit = route('app/api/transactions/[id]/route.ts', db); const id = first.data.data.id;
  assert.equal((await edit.PATCH(request({ amount: 15 }), params(id))).status, 200); assert.equal(db.get(p('creditCards/card/used')), 35);
  assert.equal((await edit.PATCH(request({ type: 'expense', paymentMethod: 'wallet', wallet: 'cash', amount: 15 }), params(id))).status, 200);
  assert.equal(db.get(p('creditCards/card/used')), 20); assert.equal(db.get(p(`transactions/${id}/type`)), 'expense');
  assert.equal(db.get(p(`transactions/${id}/creditCardId`)) ?? null, null);
});

test('partial wallet-to-card conversion charges full amount with effective existing expense type', async () => {
  const db = fixture(); db.data.users[userId].transactions.ordinary.type = 'expense';
  const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request({ paymentMethod: 'credit_card', creditCardId: 'card' }), params('ordinary'));
  assert.equal(result.status, 200); assert.equal(db.get(p('transactions/ordinary/type')), 'credit_expense');
  assert.equal(db.get(p('creditCards/card/used')), 21);
});

for (const method of ['invalid', null, false, 1, {}]) test(`card purchase PATCH rejects malformed payment method ${JSON.stringify(method)}`, async () => {
  const db = fixture();
  db.put(p('transactions/charge'), base('charge', 'credit_expense', 10, { creditCardId: 'card', paymentMethod: 'credit_card' }));
  db.put(p('creditCards/card/used'), 10); db.put(p('creditCards/card/limit'), 20);
  const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request({ type: 'credit_expense', paymentMethod: method, amount: 50 }), params('charge'));
  assert.equal(result.status, 400); unchanged(db, before);
});

for (const method of ['invalid', null]) test(`transaction POST rejects malformed payment method ${JSON.stringify(method)}`, async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/transactions/route.ts', db).POST(request({ type: 'income', amount: 5, wallet: 'cash', categoryId: 'food', date: '2026-12-03', paymentMethod: method }));
  assert.equal(result.status, 400); unchanged(db, before);
});

test('CSV resolved payment category rejects whole batch without fingerprints or import log', async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users);
  const result = await route('app/api/import/route.ts', db).POST(request({ rows: [
    { type: 'income', amount: 3, wallet: 'cash', description: 'Valid first row', date: '2026-12-03', category: 'Food' },
    { type: 'transfer', amount: 5, wallet: 'cash', description: 'Reserved payment row', date: '2026-12-03', category: 'Payment' },
  ], fileName: 'fixture.csv' }));
  assert.equal(result.status, 400); unchanged(db, before);
  assert.equal(db.get(p('importFingerprints')), undefined); assert.equal(db.get(p('importLogs')), undefined);
});

test('failed card-payment atomic commit leaves ledger and both card debts unchanged', async () => {
  const db = fixture(); const before = JSON.stringify(db.data.users); db.failAt = 1;
  const result = await route('app/api/transactions/[id]/route.ts', db).PATCH(request({ creditCardId: 'otherCard', amount: 30 }), params('pay'));
  assert.equal(result.status, 500); unchanged(db, before);
});
