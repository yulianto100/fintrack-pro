const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Database, load, userId, request } = require('./route-fixture.cjs');
const key = 'fixture-signature-secret';
const source = () => ({
  auth: { passwordHash: 'do-not-export', sessionVersion: 1 }, profile: { email: 'private@fixture.invalid' },
  locks: { financial: {} }, pushSubscriptions: { secret: 'do-not-export' },
  walletAccounts: { bank: { id: 'bank', userId, type: 'bank', balance: 120, openingBalance: 100 } },
  creditCards: { card: { id: 'card', userId, limit: 1000, used: 10 } },
  categories: { food: { id: 'food', userId, name: 'Food', type: 'expense' } },
  transactions: { tx: { id: 'tx', userId, type: 'income', amount: 20, wallet: 'bank', walletAccountId: 'bank', date: '2026-12-03', categoryId: 'food' } },
  portfolio: { deposits: { dep: { id: 'dep', userId, nominal: 100, payoutTransactionId: 'deleted-payout', maturedAt: '2020-01-01' } },
    sbn: { sbn: { id: 'sbn', userId, nominal: 100 } }, gold: {}, stocks: {}, reksadana: {} },
  loans: { loan: { id: 'loan', userId, principalAmount: 50, paidAmount: 0, remainingAmount: 50 } }, loanPayments: {},
  bills: {}, budgets: {}, goals: {}, recurringTransactions: {}, netWorthHistory: {},
  financialRequests: { 'payout-reviews': { deposits: { dep: { status: 'pending' } } }, 'investment-purchases': { intent: { id: 'historical-holding', userId } } },
  importFingerprints: { fp: 'tx' }, importLogs: {}, notifications: {}, notificationIndex: {},
});
function helpers() { return load('lib/financial-backup.ts', new Database({})); }

test('backup includes all financial groups and durable receipts, excludes identity and runtime secrets', () => {
  const { createFinancialBackup, verifyFinancialBackup } = helpers();
  const archive = createFinancialBackup(source(), userId, key);
  const checked = verifyFinancialBackup(JSON.parse(JSON.stringify(archive)), userId, key);
  assert.equal(archive.schemaVersion, 1);
  assert.equal(checked.data.walletAccounts.bank.openingBalance, 100);
  assert.equal(checked.data.portfolio.sbn.sbn.nominal, 100);
  assert.equal(checked.data.financialRequests['payout-reviews'].deposits.dep.status, 'pending');
  assert.equal(checked.data.portfolio.deposits.dep.payoutTransactionId, 'deleted-payout');
  for (const forbidden of ['auth', 'profile', 'locks', 'pushSubscriptions']) assert.equal(checked.data[forbidden], undefined);
  assert.ok(!JSON.stringify(archive).includes('do-not-export'));
});

test('backup limits payloads and refuses unknown groups or nested foreign ownership', () => {
  const { createFinancialBackup, verifyFinancialBackup } = helpers();
  const huge = source(); huge.transactions.tx.attachmentData = 'A'.repeat(3 * 1024 * 1024);
  assert.throws(() => createFinancialBackup(huge, userId, key), /3 MB|besar/i);
  const foreign = source(); foreign.financialRequests['investment-purchases'].intent.userId = 'other-owner';
  assert.throws(() => createFinancialBackup(foreign, userId, key), /akun|owner/i);
  const archive = createFinancialBackup(source(), userId, key);
  const forged = JSON.parse(JSON.stringify(archive)); forged.data.auth = { passwordHash: 'malicious' };
  assert.throws(() => verifyFinancialBackup(forged, userId, key), /signature|tanda tangan/i);
});

test('backup rejects tampering, wrong owner, invalid schema and unsafe key paths', () => {
  const { createFinancialBackup, verifyFinancialBackup } = helpers();
  const archive = createFinancialBackup(source(), userId, key);
  const changed = JSON.parse(JSON.stringify(archive)); changed.data.transactions.tx.amount = 999;
  assert.throws(() => verifyFinancialBackup(changed, userId, key), /signature|tanda tangan/i);
  assert.throws(() => verifyFinancialBackup(archive, 'other-user', key), /akun|owner/i);
  assert.throws(() => verifyFinancialBackup({ ...archive, schemaVersion: 999 }, userId, key), /versi|version/i);
  assert.throws(() => createFinancialBackup({ transactions: { 'bad/path': { amount: 1 } } }, userId, key), /key|path|kunci/i);
  assert.throws(() => createFinancialBackup({ transactions: { tx: { id: 'tx', userId: 'other-user' } } }, userId, key), /akun|owner/i);
});

test('preview is read-only and restore only fills missing data, preserving auth and other user fields', () => {
  const { createFinancialBackup, planFinancialRestore } = helpers();
  const archive = createFinancialBackup(source(), userId, key);
  const current = source(); delete current.transactions; delete current.walletAccounts;
  current.auth.passwordHash = 'new-password-hash'; current.profile.name = 'New name';
  const before = JSON.stringify(current);
  const plan = planFinancialRestore(current, archive.data);
  assert.equal(plan.conflicts.length, 0); assert.ok(plan.missing > 0);
  assert.equal(JSON.stringify(current), before);
  const restored = { ...current, ...plan.data };
  assert.equal(restored.auth.passwordHash, 'new-password-hash'); assert.equal(restored.profile.name, 'New name');
  assert.equal(restored.transactions.tx.walletAccountId, 'bank');
  assert.equal(planFinancialRestore(restored, archive.data).missing, 0);
});

test('restore preserves unrelated future portfolio and financial request scopes', async () => {
  const db = new Database(source()); const route = load('app/api/backup/route.ts', db, {}, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}/transactions/tx`, null);
  db.put(`users/${userId}/portfolio/futureAsset`, { future: { amount: 7 } });
  db.put(`users/${userId}/financialRequests/futureIntent`, { keep: { status: 'accepted' } });
  const preview = await route.POST(backupRequest('preview', archive));
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.data.data.revision, confirmation: 'PULIHKAN' }) });
  const result = await route.POST(restore); assert.equal(result.status, 200);
  assert.deepEqual(db.get(`users/${userId}/portfolio/futureAsset`), { future: { amount: 7 } });
  assert.deepEqual(db.get(`users/${userId}/financialRequests/futureIntent`), { keep: { status: 'accepted' } });
});

for (const scenario of ['deleted deposit target', 'deleted historical bill payment']) test(`export preserves ${scenario} but restore remains blocked`, async () => {
  const user = source();
  if (scenario === 'deleted deposit target') {
    user.walletAccounts.target = { id: 'target', userId, type: 'bank', balance: 0, openingBalance: 0 };
    user.portfolio.deposits.dep.targetWalletAccountId = 'target';
  } else {
    user.transactions.legacy = { id: 'legacy', userId, type: 'expense', amount: 5, wallet: 'cash', date: '2020-01-01' };
    user.bills.bill = { id: 'bill', userId, amount: 5, isPaid: true, paidTransactionId: 'legacy' };
  }
  const db = new Database(user);
  const lock = load('lib/financial-lock.ts', db);
  const mocks = { '@/lib/financial-lock': lock };
  const route = load('app/api/backup/route.ts', db, mocks, globals);
  const deletingWallet = scenario === 'deleted deposit target';
  const deleting = load(deletingWallet ? 'app/api/wallet-accounts/[id]/route.ts' : 'app/api/transactions/[id]/route.ts', db, mocks);
  const id = deletingWallet ? 'target' : 'legacy';
  assert.equal((await deleting.DELETE(request({}), { params: Promise.resolve({ id }) })).status, 200);
  const before = JSON.stringify(db.data.users);
  const exported = await route.GET(); assert.equal(exported.status, 200, JSON.stringify(exported.data));
  const archive = JSON.parse(JSON.stringify(exported.data));
  if (deletingWallet) {
    assert.equal(archive.data.walletAccounts.target, undefined);
    assert.deepEqual(archive.data.portfolio.deposits.dep, user.portfolio.deposits.dep);
  } else {
    assert.equal(archive.data.transactions.legacy, undefined);
    assert.deepEqual(archive.data.bills.bill, user.bills.bill);
  }
  const preview = await route.POST(backupRequest('preview', archive));
  assert.equal(preview.status, 400); assert.match(preview.data.error, /relasi/i);
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'restore', backup: archive, revision: '0'.repeat(64), confirmation: 'PULIHKAN' }) });
  assert.equal((await route.POST(restore)).status, 400);
  assert.equal(JSON.stringify(db.data.users), before);
});

test('restore refuses changed balances, unexpected new records, missing references and foreign owner', () => {
  const { createFinancialBackup, verifyFinancialBackup, planFinancialRestore } = helpers();
  const archive = createFinancialBackup(source(), userId, key);
  const current = source(); current.walletAccounts.bank.balance = 99;
  assert.ok(planFinancialRestore(current, archive.data).conflicts.length > 0);
  const newer = source(); newer.transactions.extra = { id: 'extra', userId, amount: 1 };
  assert.ok(planFinancialRestore(newer, archive.data).conflicts.length > 0);
  const broken = source(); delete broken.walletAccounts.bank;
  const brokenArchive = createFinancialBackup(broken, userId, key);
  assert.throws(() => verifyFinancialBackup(brokenArchive, userId, key), /wallet|rekening|reference|relasi/i);
});

const globals = { process: { env: { NEXTAUTH_SECRET: key } } };
function backupRequest(action, backup, revision) {
  return new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ action, backup, revision }) });
}

test('configured application origin remains valid behind a different internal Request URL', async () => {
  const db = new Database(source());
  const route = load('app/api/backup/route.ts', db, {}, { process: { env: { NEXTAUTH_SECRET: key, NEXTAUTH_URL: 'https://public.fixture.invalid' } } });
  const archive = (await route.GET()).data;
  const valid = new Request('http://internal-host:3000/api/backup', { method: 'POST', headers: { origin: 'https://public.fixture.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'preview', backup: archive }) });
  assert.equal((await route.POST(valid)).status, 200);
  const spoofed = new Request('http://internal-host:3000/api/backup', { method: 'POST', headers: { origin: 'https://evil.invalid', 'content-type': 'application/json', 'x-forwarded-host': 'evil.invalid' }, body: JSON.stringify({ action: 'preview', backup: archive }) });
  assert.equal((await route.POST(spoofed)).status, 403);
});

test('backup endpoint requires auth, never exports secrets, preview cannot write and restore needs confirmation', async () => {
  const db = new Database(source());
  const route = load('app/api/backup/route.ts', db, {}, globals);
  const result = await route.GET(); assert.equal(result.status, 200);
  const archive = result.data;
  assert.equal(archive.schemaVersion, 1); assert.equal(archive.ownerId, userId);
  const before = JSON.stringify(db.data);
  const preview = await route.POST(backupRequest('preview', archive));
  assert.equal(preview.status, 200); assert.equal(preview.data.data.missing, 0);
  assert.equal(JSON.stringify(db.data), before);
  const denied = await route.POST(backupRequest('restore', archive, preview.data.data.revision));
  assert.equal(denied.status, 400); assert.equal(JSON.stringify(db.data), before);
  const anonymous = load('app/api/backup/route.ts', db, { 'next-auth': { getServerSession: async () => null } }, globals);
  assert.equal((await anonymous.GET()).status, 401);
});

test('backup preview and restore failures never report success or alter financial data', async () => {
  const db = new Database(source()); const route = load('app/api/backup/route.ts', db, {}, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}/transactions/tx`, null);
  const preview = await route.POST(backupRequest('preview', archive));
  const before = JSON.stringify(db.data.users);
  const original = db.ref.bind(db);
  db.ref = (relative = '') => { const ref = original(relative); if (relative === `users/${userId}`) ref.transaction = async () => { throw new Error('fixture restore failure'); }; return ref; };
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.data.data.revision, confirmation: 'PULIHKAN' }) });
  const result = await route.POST(restore); assert.equal(result.status, 500); assert.equal(result.data.success, false);
  assert.equal(JSON.stringify(db.data.users), before);
});

test('restore conflict is all-or-nothing, other accounts and runtime identity stay unchanged', async () => {
  const db = new Database(source()); db.data.users.other = { auth: { passwordHash: 'untouched' }, transactions: { other: { amount: 999 } } };
  const route = load('app/api/backup/route.ts', db, {}, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}/transactions/tx`, null);
  db.put(`users/${userId}/walletAccounts/bank/balance`, 99);
  const before = JSON.stringify(db.data.users);
  const preview = await route.POST(backupRequest('preview', archive)); assert.equal(preview.status, 200); assert.ok(preview.data.data.conflicts.length);
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.data.data.revision, confirmation: 'PULIHKAN' }) });
  assert.equal((await route.POST(restore)).status, 409);
  assert.equal(JSON.stringify(db.data.users), before);
});

test('real financial lock cannot resurrect a deleted account ledger', async () => {
  const db = new Database(source());
  const lock = load('lib/financial-lock.ts', db);
  const route = load('app/api/backup/route.ts', db, { '@/lib/financial-lock': lock }, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}`, null);
  const preview = await route.POST(backupRequest('preview', archive)); assert.equal(preview.status, 200);
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.data.data.revision, confirmation: 'PULIHKAN' }) });
  assert.equal((await route.POST(restore)).status, 409);
  for (const node of ['transactions', 'walletAccounts', 'auth', 'profile']) assert.equal(db.get(`users/${userId}/${node}`), undefined);
  assert.equal(db.get(`users/${userId}/locks/financial`), undefined);
});

for (const identity of ['credentials', 'google']) test(`real-lock restore preserves existing ${identity} identity`, async () => {
  const user = source();
  if (identity === 'google') { delete user.auth; user.profile.id = userId; }
  const db = new Database(user);
  const lock = load('lib/financial-lock.ts', db);
  const route = load('app/api/backup/route.ts', db, { '@/lib/financial-lock': lock }, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}/transactions/tx`, null);
  const preview = await route.POST(backupRequest('preview', archive));
  const restore = new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin: 'https://fixture.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.data.data.revision, confirmation: 'PULIHKAN' }) });
  assert.equal((await route.POST(restore)).status, 200);
  assert.equal(db.get(`users/${userId}/transactions/tx/amount`), 20);
  assert.deepEqual(db.get(`users/${userId}/auth`), user.auth);
  assert.deepEqual(db.get(`users/${userId}/profile`), user.profile);
});

test('atomic restore rejects stale preview and forged origin; valid retry is a no-op', async () => {
  const db = new Database(source()); const route = load('app/api/backup/route.ts', db, {}, globals);
  const archive = (await route.GET()).data;
  db.put(`users/${userId}/transactions/tx`, null);
  const preview = await route.POST(backupRequest('preview', archive)); assert.equal(preview.status, 200); assert.equal(preview.data.data.conflicts.length, 0);
  const restoreReq = (revision = preview.data.data.revision, origin = 'https://fixture.invalid') => new Request('https://fixture.invalid/api/backup', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', backup: archive, revision, confirmation: 'PULIHKAN' }) });
  const forged = restoreReq(preview.data.data.revision, 'https://attacker.invalid');
  assert.equal((await route.POST(forged)).status, 403);
  const restored = await route.POST(restoreReq()); assert.equal(restored.status, 200);
  assert.equal(db.get(`users/${userId}/transactions/tx/amount`), 20);
  assert.equal(db.get(`users/${userId}/auth/passwordHash`), 'do-not-export');
  const rePreview = await route.POST(backupRequest('preview', archive)); assert.equal(rePreview.data.data.missing, 0);
  const stale = restoreReq(); assert.equal((await route.POST(stale)).status, 409);
  const fresh = restoreReq(rePreview.data.data.revision);
  assert.equal((await route.POST(fresh)).status, 200);
});
