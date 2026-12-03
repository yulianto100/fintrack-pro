const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Database, load, userId, request, params } = require('./route-fixture.cjs');
const p = rel => `users/${userId}/${rel}`;
function fixture() {
  const db = new Database({ auth: { passwordHash: 'fixture-hash' }, profile: { id: userId },
    transactions: { normal: { id: 'normal', userId, type: 'income', amount: 100, wallet: 'cash', date: '2026-12-03' },
      linked: { id: 'linked', userId, type: 'loan_repayment', amount: 10, wallet: 'cash', loanId: 'loan' },
      purchase: { id: 'purchase', userId, type: 'credit_expense', amount: 20, creditCardId: 'card' } },
    creditCards: { card: { id: 'card', userId, used: 20, limit: 100 } }, categories: { food: { id: 'food', name: 'Food', icon: 'x' } },
    loans: { loan: { id: 'loan', userId, personName: 'Fixture', principalAmount: 100, paidAmount: 10, remainingAmount: 90, status: 'active' } },
    walletAccounts: { bank: { id: 'bank', userId, type: 'bank', openingBalance: 100, balance: 100 } },
    portfolio: { stocks: { asset: { id: 'asset', userId, symbol: 'FIXTURE', lots: 1, avgPrice: 10 } } },
  });
  db.data.users.other = { profile: { id: 'other' }, transactions: { keep: { amount: 99 } } };
  return db;
}
function route(file, db) { return load(file, db, { '@/lib/financial-lock': load('lib/financial-lock.ts', db) }); }
async function rejectsWithoutDatabaseAccess(file, method, body, options = {}) {
  const db = fixture(); const before = JSON.stringify(db.data);
  const handler = route(file, db); let refs = 0;
  const original = db.ref.bind(db); db.ref = (...args) => { refs++; return original(...args); };
  const result = await handler[method]({ ...request(body), ...(options.url ? { url: options.url } : {}) }, params(options.id ?? '/'));
  assert.equal(result.status, 400, `${file} ${method}: ${JSON.stringify(result.data)}`);
  assert.equal(refs, 0, `${file}: invalid key must be rejected before DB/lock access`);
  assert.equal(JSON.stringify(db.data), before);
}

test('database keys reject parent aliases and preserve valid generated and Unicode IDs', () => {
  const { isDatabaseKey } = load('lib/firebase-key.ts', new Database({}));
  for (const bad of ['', ' ', '/', '//', 'normal/', '/normal', 'a/b', '.', '..', 'a#b', 'a$b', 'a[b', 'a]b', 'a\u0000b', 'a\nb', 'a\u007fb', null, undefined, 1, {}, [], 'x'.repeat(769), 'é'.repeat(385)]) assert.equal(isDatabaseKey(bad), false, String(bad));
  for (const good of ['normal', '-O_fixturePushKey', 'tx_01234-5678', 'recur_key_2026-12-03', 'rekening lama', '日本語', '%2F', 'x'.repeat(768), 'é'.repeat(384)]) assert.equal(isDatabaseKey(good), true, good);
});

for (const method of ['DELETE', 'PATCH']) test(`bulk ${method} rejects whole malformed batch before any DB or Storage access`, async () => {
  for (const ids of [['/'], ['normal', '/'], ['normal', null], ['normal', ''], ['normal/']]) {
    await rejectsWithoutDatabaseAccess('app/api/transactions/bulk/route.ts', method, { ids, categoryId: 'food' });
  }
  if (method === 'PATCH') await rejectsWithoutDatabaseAccess('app/api/transactions/bulk/route.ts', method, { ids: ['normal'], categoryId: '/' });
});

for (const [file, methods] of [
  ['transactions/[id]', ['PATCH', 'DELETE']], ['transactions/[id]/attachment', ['GET', 'POST', 'DELETE']],
  ['wallet-accounts/[id]', ['PATCH', 'DELETE']], ['credit-cards/[id]', ['PATCH', 'DELETE']], ['credit-cards/[id]/pay', ['POST']],
  ['loans/[id]', ['PATCH', 'DELETE']], ['loans/[id]/payments', ['GET', 'POST']], ['bills/[id]', ['PATCH', 'DELETE']],
  ['bills/[id]/pay', ['POST']], ['goals/[id]', ['PATCH', 'DELETE']], ['categories/[id]', ['PATCH', 'DELETE']],
  ['recurring-transactions/[id]', ['PATCH', 'DELETE']], ['notifications/[id]', ['DELETE']],
]) test(`${file} rejects slash path parameter before reading or mutating parent group`, async () => {
  for (const method of methods) await rejectsWithoutDatabaseAccess(`app/api/${file}/route.ts`, method, { amount: 1, wallet: 'cash', walletType: 'cash', name: 'Fixture', title: 'Fixture', isActive: true });
});

for (const group of ['stocks', 'gold', 'deposits', 'sbn', 'reksadana']) test(`${group} rejects body and query parent aliases`, async () => {
  await rejectsWithoutDatabaseAccess(`app/api/portfolio/${group}/route.ts`, 'DELETE', {}, { url: `https://fixture.invalid/api/portfolio/${group}?id=%2F` });
  await rejectsWithoutDatabaseAccess(`app/api/portfolio/${group}/route.ts`, 'PATCH', { id: '/', notes: 'Fixture' });
});

test('budget category and deletion IDs must be single keys', async () => {
  await rejectsWithoutDatabaseAccess('app/api/budget/route.ts', 'DELETE', {}, { url: 'https://fixture.invalid/api/budget?id=%2F' });
  await rejectsWithoutDatabaseAccess('app/api/budget/route.ts', 'POST', { categoryId: '/', month: '2026-12', limitAmount: 100 });
});

for (const [file, method, body, id] of [
  ['transactions', 'POST', { type: 'income', amount: 1, wallet: 'bank', walletAccountId: '/', categoryId: 'food', date: '2026-12-03' }],
  ['transactions', 'POST', { type: 'transfer', amount: 1, wallet: 'cash', toWallet: 'bank', toWalletAccountId: '/', date: '2026-12-03' }],
  ['transactions', 'POST', { type: 'expense', paymentMethod: 'credit_card', creditCardId: '/', amount: 1, categoryId: 'food', date: '2026-12-03' }],
  ['transactions', 'POST', { type: 'income', amount: 1, wallet: 'cash', categoryId: '/', date: '2026-12-03' }],
  ['transactions/[id]', 'PATCH', { categoryId: '/' }, 'normal'],
  ['transactions/[id]', 'PATCH', { walletAccountId: '/' }, 'normal'],
  ['transactions/[id]', 'PATCH', { toWalletAccountId: '/' }, 'normal'],
  ['transactions/[id]', 'PATCH', { creditCardId: '/' }, 'purchase'],
  ['loans', 'POST', { personName: 'Fixture', principalAmount: 1, walletAccountId: '/' }],
  ['loans/[id]/payments', 'POST', { amount: 1, walletAccountId: '/' }, 'loan'],
  ['credit-cards/[id]/pay', 'POST', { walletType: 'bank', walletAccountId: '/', amount: 1 }, 'card'],
  ['bills/[id]/pay', 'POST', { wallet: 'bank', walletAccountId: '/' }, 'bill'],
  ['transfers/external', 'POST', { amount: 1, fromWallet: 'cash', toUserId: '/', toUserName: 'Other', toWalletAccountId: 'bank', requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
  ['transfers/external', 'POST', { amount: 1, fromWallet: 'cash', toUserId: 'other', toUserName: 'Other', toWalletAccountId: '/', requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
  ['transfers/external', 'POST', { amount: 1, fromWallet: 'bank', fromWalletAccountId: '/', toUserId: 'other', toUserName: 'Other', toWalletAccountId: 'bank', requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
  ['recurring-transactions', 'POST', { type: 'income', amount: 1, categoryId: 'food', categoryName: 'Food', categoryIcon: 'x', wallet: 'bank', walletAccountId: '/', description: 'Fixture', frequency: 'monthly' }],
  ['recurring-transactions/[id]', 'PATCH', { walletAccountId: '/' }, 'schedule'],
  ['portfolio/stocks', 'POST', { symbol: 'FIXTURE', lots: 1, avgPrice: 1, funding: { wallet: 'bank', walletAccountId: '/' }, requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
  ['portfolio/stocks', 'PATCH', { id: 'asset', action: 'sell', sellLots: 1, sellPrice: 1, targetWallet: 'bank', targetWalletAccountId: '/' }],
  ['portfolio/gold', 'PATCH', { id: 'asset', action: 'sell', sellGrams: 1, sellPrice: 1, targetWallet: 'bank', targetWalletAccountId: '/' }],
  ['portfolio/deposits', 'POST', { bankName: 'Fixture', nominal: 1, interestRate: 0, tenorMonths: 1, startDate: '2026-12-03', targetWalletAccountId: '/' }],
]) test(`${file} ${method} rejects path aliases in relation fields ${JSON.stringify(Object.keys(body).filter(k => /Id$/.test(k)))}`, async () => {
  await rejectsWithoutDatabaseAccess(`app/api/${file}/route.ts`, method, body, { id: id || 'normal' });
});

test('notification read batches reject parent aliases before the first DB reference', async () => {
  await rejectsWithoutDatabaseAccess('app/api/notifications/route.ts', 'PATCH', { ids: ['normal', '/'] });
});

test('notification ID with empty dedupe suffix cannot clear the entire index', async () => {
  const db = fixture(); db.put(p('notifications/dedupe_'), { id: 'dedupe_', read: false });
  db.put(p('notificationIndex/keep'), { status: 'sent' });
  const result = await route('app/api/notifications/[id]/route.ts', db).DELETE(request({}), params('dedupe_'));
  assert.equal(result.status, 200);
  assert.equal(db.get(p('notifications/dedupe_')), undefined);
  assert.deepEqual(db.get(p('notificationIndex/keep')), { status: 'sent' });
});

test('valid bulk delete preserves linked guard, other users and card debt accounting', async () => {
  const db = fixture(); const handler = route('app/api/transactions/bulk/route.ts', db);
  const result = await handler.DELETE(request({ ids: ['normal', 'purchase', 'linked'] }));
  assert.equal(result.status, 200); assert.equal(result.data.data.deleted, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(result.data.data.failed)), ['linked']);
  assert.equal(db.get(p('transactions/normal')), undefined); assert.equal(db.get(p('transactions/purchase')), undefined);
  assert.equal(db.get(p('transactions/linked/amount')), 10); assert.equal(db.get(p('creditCards/card/used')), 0);
  assert.equal(db.get('users/other/transactions/keep/amount'), 99);
});

test('valid legacy keys retain bulk recategorization and named record deletion', async () => {
  const db = fixture(); const handler = route('app/api/transactions/bulk/route.ts', db);
  const changed = await handler.PATCH(request({ ids: ['normal'], categoryId: 'food' }));
  assert.equal(changed.status, 200); assert.equal(changed.data.data.updated, 1); assert.equal(db.get(p('transactions/normal/categoryName')), 'Food');
  const removed = await route('app/api/portfolio/stocks/route.ts', db).DELETE({ ...request({}), url: 'https://fixture.invalid/api/portfolio/stocks?id=asset' });
  assert.equal(removed.status, 200); assert.equal(db.get(p('portfolio/stocks/asset')), undefined);
});
