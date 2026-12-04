const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { Database, load, userId, request, params } = require('./route-fixture.cjs');
const p = rel => `users/${userId}/${rel}`;
const tx = (id, type, amount, extra = {}) => ({ id, userId, type, amount, wallet: 'cash', date: '2026-12-03', categoryId: 'food', ...extra });
const route = (file, db, extra = {}, globals = {}) => load(file, db, { '@/lib/financial-lock': load('lib/financial-lock.ts', db), ...extra }, globals);
function callback(file, name, context) {
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) { if (!found && ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node.initializer; ts.forEachChild(node, visit); }
  visit(ast); assert.ok(found, `${file}: ${name}`);
  return vm.runInNewContext(ts.transpileModule(found.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
}

for (const kind of ['single', 'bulk']) test(`legacy card purchase ${kind} delete reverses card debt`, async () => {
  const db = new Database({
    locks: {},
    creditCards: { card: { id: 'card', used: 50, limit: 100 } },
    transactions: { legacy: tx('legacy', 'expense', 50, { paymentMethod: 'credit_card', creditCardId: 'card' }) },
  });
  const handler = route(kind === 'single' ? 'app/api/transactions/[id]/route.ts' : 'app/api/transactions/bulk/route.ts', db);
  const result = kind === 'single'
    ? await handler.DELETE(request({}), params('legacy'))
    : await handler.DELETE(request({ ids: ['legacy'] }));
  assert.equal(result.status, 200);
  assert.equal(db.get(p('transactions/legacy')), undefined);
  assert.equal(db.get(p('creditCards/card/used')), 0);
});

for (const kind of ['single', 'bulk']) for (const marker of ['tag', 'category']) test(`legacy card payment ${kind} delete restores debt with ${marker} marker`, async () => {
  const db = new Database({
    creditCards: { card: { id: 'card', used: 20, limit: 100 } },
    transactions: { payment: tx('payment', 'expense', 80, {
      paymentMethod: 'wallet', creditCardId: 'card',
      ...(marker === 'tag' ? { tags: ['credit_card_payment'] } : { categoryId: 'credit_card_payment' }),
    }) },
  });
  const handler = route(kind === 'single' ? 'app/api/transactions/[id]/route.ts' : 'app/api/transactions/bulk/route.ts', db);
  const result = kind === 'single'
    ? await handler.DELETE(request({}), params('payment'))
    : await handler.DELETE(request({ ids: ['payment'] }));
  assert.equal(result.status, 200);
  assert.equal(db.get(p('transactions/payment')), undefined);
  assert.equal(db.get(p('creditCards/card/used')), 100);
});

for (const kind of ['single', 'bulk']) test(`failed ${kind} transaction delete keeps the receipt file for the surviving row`, async () => {
  const receiptPath = p('transactions/charge/receipt-fixture.png');
  const db = new Database({
    locks: {},
    creditCards: { card: { id: 'card', used: 50, limit: 100 } },
    transactions: { charge: tx('charge', 'credit_expense', 50, { paymentMethod: 'credit_card', creditCardId: 'card', attachmentPath: receiptPath }) },
  });
  db.failAt = 1;
  let fileExists = true;
  const storage = { file: path => { assert.equal(path, receiptPath); return { delete: async () => { fileExists = false; } }; } };
  const handler = route(kind === 'single' ? 'app/api/transactions/[id]/route.ts' : 'app/api/transactions/bulk/route.ts', db, {
    '@/lib/firebase-admin': { getAdminDatabase: () => db, getAdminStorageBucket: () => storage },
  });
  const result = kind === 'single'
    ? await handler.DELETE(request({}), params('charge'))
    : await handler.DELETE(request({ ids: ['charge'] }));
  assert.equal(result.status, kind === 'single' ? 500 : 200);
  if (kind === 'bulk') {
    assert.equal(result.data.data.deleted, 0);
    assert.equal(result.data.data.failed[0], 'charge');
  }
  assert.equal(db.get(p('transactions/charge/amount')), 50);
  assert.equal(db.get(p('creditCards/card/used')), 50);
  assert.equal(fileExists, true);
});

for (const scope of ['stocks', 'gold']) test(`${scope} create retry never overwrites a confirmed edit`, async () => {
  const db = new Database({ locks: {}, transactions: { fund: tx('fund', 'income', 100) }, portfolio: { [scope]: {} } });
  let reached, resume;
  const paused = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  let pausedOnce = false;
  const original = db.ref.bind(db);
  db.ref = (path = '') => {
    const ref = original(path);
    if (path.startsWith(p(`portfolio/${scope}/`)) && !pausedOnce) {
      const get = ref.get;
      ref.get = async () => {
        const snap = await get();
        pausedOnce = true; reached(); await gate;
        return snap;
      };
    }
    return ref;
  };
  const handler = route(`app/api/portfolio/${scope}/route.ts`, db);
  const requestId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const createBody = scope === 'stocks'
    ? { symbol: 'FIXTURE', lots: 1, avgPrice: 1, requestId }
    : { grams: 1, source: 'Antam', buyPrice: 1, requestId };
  const delayed = handler.POST(request(createBody));
  await paused;
  const immediate = await handler.POST(request(createBody));
  assert.equal(immediate.status, 201);
  const id = immediate.data.data.id;
  const editBody = scope === 'stocks' ? { id, lots: 5 } : { id, grams: 5 };
  assert.equal((await handler.PATCH(request(editBody))).status, 200);
  resume();
  const replay = await delayed;
  assert.equal(replay.status, 201);
  assert.equal(replay.data.data.id, id);
  assert.equal(db.get(p(`portfolio/${scope}/${id}/${scope === 'stocks' ? 'lots' : 'grams'}`)), 5);
});

test('recurring card purchase survives API storage, runs without cash and charges only once', async () => {
  const db = new Database({
    locks: {},
    creditCards: { card: { id: 'card', used: 10, limit: 100 } },
    transactions: {},
  });
  const created = await route('app/api/recurring-transactions/route.ts', db).POST(request({
    type: 'expense', amount: 10, wallet: 'cash', categoryId: 'food', categoryName: 'Food', categoryIcon: 'x',
    description: 'Monthly card subscription', frequency: 'monthly',
    paymentMethod: 'credit_card', creditCardId: 'card', creditCardName: 'Fixture card',
  }));
  assert.equal(created.status, 201);
  const schedule = created.data.data;
  assert.equal(schedule.paymentMethod, 'credit_card');
  assert.equal(schedule.creditCardId, 'card');
  class Clock extends Date { static now() { return Date.parse(`${schedule.nextRunDate}T12:00:00Z`); } }
  const cron = route('app/api/cron/recurring/route.ts', db, {}, { Date: Clock, process: { env: { CRON_SECRET: 'fixture' } } });
  const req = { headers: new Headers({ authorization: 'Bearer fixture' }) };
  assert.equal((await cron.GET(req)).data.processed, 1);
  const generated = db.get(p(`transactions/recur_${schedule.id}_${schedule.nextRunDate}`));
  assert.equal(generated.type, 'credit_expense');
  assert.equal(generated.paymentMethod, 'credit_card');
  assert.equal(generated.creditCardId, 'card');
  assert.equal(db.get(p('creditCards/card/used')), 20);
  assert.equal((await cron.GET(req)).data.processed, 0);
  assert.equal(Object.keys(db.get(p('transactions'))).length, 1);
  assert.equal(db.get(p('creditCards/card/used')), 20);
});

for (const card of [null, { id: 'card', used: 95, limit: 100 }]) test(`recurring card failure leaves ledger and due date unchanged: ${card ? 'limit' : 'missing card'}`, async () => {
  const db = new Database({
    creditCards: card ? { card } : {},
    transactions: { fund: tx('fund', 'income', 100) },
    recurringTransactions: { schedule: {
      userId, type: 'expense', amount: 10, wallet: 'cash', categoryId: 'food', categoryName: 'Food', categoryIcon: 'x',
      description: 'Fixture subscription', frequency: 'monthly', nextRunDate: '2026-12-03', isActive: true,
      paymentMethod: 'credit_card', creditCardId: 'card',
    } },
  });
  const before = JSON.stringify(db.data);
  const cron = route('app/api/cron/recurring/route.ts', db, {}, { process: { env: { CRON_SECRET: 'fixture' } } });
  assert.equal((await cron.GET({ headers: new Headers({ authorization: 'Bearer fixture' }) })).data.processed, 0);
  assert.equal(JSON.stringify(db.data), before);
});

for (const fields of [
  { paymentMethod: 'credit_card' },
  { paymentMethod: 'credit_card', creditCardId: 'bad/id' },
  { paymentMethod: 'credit_card', creditCardId: 'card', type: 'income' },
  { paymentMethod: 'invalid' },
]) test(`invalid recurring payment fields never generate a cash transaction: ${JSON.stringify(fields)}`, async () => {
  const db = new Database({
    creditCards: { card: { id: 'card', used: 10, limit: 100 } },
    transactions: { fund: tx('fund', 'income', 100) },
    recurringTransactions: { schedule: {
      userId, type: 'expense', amount: 10, wallet: 'cash', categoryId: 'food', categoryName: 'Food', categoryIcon: 'x',
      description: 'Fixture subscription', frequency: 'monthly', nextRunDate: '2026-12-03', isActive: true, ...fields,
    } },
  });
  const before = JSON.stringify(db.data);
  const cron = route('app/api/cron/recurring/route.ts', db, {}, { process: { env: { CRON_SECRET: 'fixture' } } });
  const result = await cron.GET({ headers: new Headers({ authorization: 'Bearer fixture' }) });
  assert.equal(result.status, 200);
  assert.equal(result.data.processed, 0);
  assert.equal(JSON.stringify(db.data), before);
});

test('transaction modal sends credit-card fields to the recurring schedule', async () => {
  let sent;
  const save = callback('components/transactions/TransactionModal.tsx', 'handleSave', {
    type: 'expense', transferMode: 'internal', getRawAmount: () => 10, categoryId: 'food', isCCPaymentEdit: false,
    paymentMethod: 'credit_card', isEdit: false, isSplit: false, creditCards: [{ id: 'card', name: 'Fixture card', limit: 1000, used: 0 }],
    creditCardId: 'card', setSaving() {}, wallet: 'cash', walletAccountId: '', description: 'Subscription', date: '2026-12-03',
    toWallet: 'bank', toWalletAccountId: '', tags: [], categories: [{ id: 'food', name: 'Food', icon: 'x' }],
    addRequestIdRef: { current: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
    recurringRequestIdRef: { current: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' },
    crypto: { randomUUID: () => 'cccccccc-cccc-cccc-cccc-cccccccccccc' },
    attachment: {}, isRecurring: true, recurringFrequency: 'monthly', capitalizeWords: s => s, learnCategoryMapping() {},
    duplicate: undefined, duplicateAcknowledged: false, createdTransactionIdRef: { current: '' },
    onClose() {}, toast: { success() {}, error() {} }, addTransaction: async () => ({ id: 'new' }),
    fetch: async (url, options) => { assert.equal(url, '/api/recurring-transactions'); sent = JSON.parse(options.body); return { ok: true, json: async () => ({ success: true, data: { id: 'rec' } }) }; },
  });
  await save();
  assert.equal(sent.paymentMethod, 'credit_card');
  assert.equal(sent.creditCardId, 'card');
  assert.equal(sent.creditCardName, 'Fixture card');
});

test('missing identity claims cannot report successful activation', async () => {
  const db = new Database({});
  const claim = await load('lib/identity-claim.ts', db).claimIdentity(db, userId, 'claim@fixture.invalid', 'claim_fixture');
  assert.ok(claim);
  await claim.release();
  assert.equal(await claim.activate(), false);
  assert.equal(db.get('identityClaims'), undefined);
});

test('concurrent distinct emails sharing a legacy index both register without stealing it', async () => {
  const db = new Database({});
  let reached, resume;
  const paused = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  let pausedOnce = false;
  const original = db.ref.bind(db);
  db.ref = (path = '') => {
    const ref = original(path);
    if (!path) {
      const update = ref.update;
      ref.update = async updates => {
        if (!pausedOnce) { pausedOnce = true; reached(); await gate; }
        return update(updates);
      };
    }
    return ref;
  };
  const register = load('app/api/auth/register/route.ts', db, { '@/lib/auth': load('lib/auth.ts', db) }).POST;
  const firstEmail = 'a.b@fixture.invalid';
  const secondEmail = 'a_dot_b@fixture.invalid';
  const password = 'Fixture-password-123';
  const delayed = register(request({ username: 'first_fixture', email: firstEmail, password }));
  await paused;
  const winner = await register(request({ username: 'second_fixture', email: secondEmail, password }));
  assert.equal(winner.status, 200);
  const { emailHashKey, legacyEmailKey } = load('lib/email-index.ts', db);
  const legacyOwner = db.get(`emailIndex/${legacyEmailKey(firstEmail)}`);
  resume();
  assert.equal((await delayed).status, 200);
  const firstUid = db.get(`emailIndex/${emailHashKey(firstEmail)}`);
  const secondUid = db.get(`emailIndex/${emailHashKey(secondEmail)}`);
  assert.ok(firstUid); assert.ok(secondUid); assert.notEqual(firstUid, secondUid);
  assert.equal(db.get('usernameIndex/first_fixture'), firstUid);
  assert.equal(db.get('usernameIndex/second_fixture'), secondUid);
  assert.equal(db.get(`emailIndex/${legacyEmailKey(firstEmail)}`), legacyOwner);
  assert.equal(db.get(`users/${firstUid}/auth/email`), firstEmail);
  assert.equal(db.get(`users/${secondUid}/auth/email`), secondEmail);
});

test('expired registration cannot steal a completed winner index', async () => {
  const db = new Database({});
  let time = 1_800_000_000_000;
  class Clock extends Date { static now() { return time; } }
  const auth = load('lib/auth.ts', db, {}, { Date: Clock });
  const provider = auth.authOptions.providers.find(p => p.id === 'credentials');
  const authorize = provider.options?.authorize || provider.authorize;
  let reached, resume;
  const paused = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  let pausedOnce = false;
  const original = db.ref.bind(db);
  db.ref = (path = '') => {
    const ref = original(path);
    if (!path) {
      const update = ref.update;
      ref.update = async updates => {
        if (!pausedOnce) { pausedOnce = true; reached(); await gate; }
        return update(updates);
      };
    }
    return ref;
  };
  const register = load('app/api/auth/register/route.ts', db, { '@/lib/auth': auth }, { Date: Clock }).POST;
  const body = { username: 'same_fixture', email: 'same@fixture.invalid', password: 'Fixture-first-password-123' };
  const delayed = register(request(body));
  await paused;
  time += 300_001;
  const winner = await register(request({ ...body, password: 'Fixture-winner-password-456' }));
  assert.equal(winner.status, 200);
  assert.ok((await authorize({ identifier: body.username, password: 'Fixture-winner-password-456' }, { headers: { 'x-forwarded-for': '192.0.2.2' } })).id);
  resume();
  const stale = await delayed;
  assert.equal(stale.status, 409);
  assert.ok((await authorize({ identifier: body.username, password: 'Fixture-winner-password-456' }, { headers: { 'x-forwarded-for': '192.0.2.2' } })).id);
  assert.equal(db.get('usernameIndex/same_fixture'), db.get('emailIndex/h_' + require('node:crypto').createHash('sha256').update(body.email).digest('hex').slice(0, 40)));
});

test('late Google setup preserves completed profile and custom categories', async () => {
  const db = new Database(null);
  const auth = load('lib/auth.ts', db);
  const data = { email: 'google@fixture.invalid', name: 'Fixture Google' };
  let reached, resume;
  const paused = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  let pausedOnce = false;
  const original = db.ref.bind(db);
  db.ref = (path = '') => {
    const ref = original(path);
    if (path === p('profile') && !pausedOnce) {
      const get = ref.get;
      ref.get = async () => { const snap = await get(); pausedOnce = true; reached(); await gate; return snap; };
    }
    return ref;
  };
  const delayed = auth.ensureUserSetup(userId, data);
  await paused;
  await auth.ensureUserSetup(userId, data);
  assert.equal((await load('app/api/categories/route.ts', db).POST(request({ name: 'Custom fixture', type: 'expense', icon: 'x' }))).status, 201);
  const complete = load('app/api/auth/complete-profile/route.ts', db, {
    'next-auth': { getServerSession: async () => ({ user: { id: userId, provider: 'google', email: data.email } }) },
  });
  assert.equal((await complete.POST(request({ username: 'google_fixture', password: 'Fixture-google-password-123' }))).status, 200);
  assert.equal(Object.keys(db.get(p('categories'))).length, 15);
  assert.equal(db.get(p('profile/profileCompleted')), true);
  resume();
  await delayed;
  assert.equal(Object.keys(db.get(p('categories'))).length, 15);
  assert.equal(db.get(p('profile/profileCompleted')), true);
  assert.ok(db.get(p('auth/passwordHash')));
});

test('same-millisecond avatar uploads keep profile URL and stored object token aligned', async () => {
  const db = new Database({ profile: { id: userId, email: 'avatar@fixture.invalid' } });
  const objects = new Map();
  let firstSaved, resumeFirst;
  const saved = new Promise(resolve => { firstSaved = resolve; });
  const gate = new Promise(resolve => { resumeFirst = resolve; });
  let saves = 0;
  const storage = {
    name: 'fixture-bucket',
    file: key => ({
      save: async (_buffer, options) => {
        objects.set(key, options.metadata.metadata.firebaseStorageDownloadTokens);
        if (saves++ === 0) { firstSaved(); await gate; }
      },
      delete: async () => { objects.delete(key); },
    }),
  };
  class Clock extends Date { static now() { return 1_800_000_000_000; } }
  const handler = route('app/api/profile/avatar/route.ts', db, {
    '@/lib/firebase-admin': { getAdminDatabase: () => db, getAdminStorageBucket: () => storage },
  }, { Date: Clock });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
  const upload = { formData: async () => ({ get: () => ({ type: 'image/png', size: png.length, arrayBuffer: async () => png }) }) };
  const first = handler.POST(upload);
  await saved;
  assert.equal((await handler.POST(upload)).status, 200);
  resumeFirst();
  assert.equal((await first).status, 200);
  const profile = db.get(p('profile'));
  const profileToken = new URL(profile.image).searchParams.get('token');
  assert.equal(objects.size, 2);
  assert.equal(profileToken, objects.get(profile.avatarPath));
});

test('bottom navigation docks at the viewport edge while keeping home-indicator space inside', () => {
  const file = 'app/(dashboard)/layout.tsx';
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let style;
  function visit(node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'nav') {
      const prop = node.attributes.properties.find(p => p.name?.getText(ast) === 'style');
      style = vm.runInNewContext(`(${prop.initializer.expression.getText(ast)})`);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(style.bottom, 0);
  assert.equal(style.paddingBottom, 'max(8px, env(safe-area-inset-bottom, 0px))');
  assert.equal(style.background, 'var(--surface-chrome)');
});

test('paid bill amount cannot drift from its recorded ledger payment', async () => {
  const db = new Database({
    locks: {},
    transactions: { fund: tx('fund', 'income', 100) },
    bills: { bill: { id: 'bill', userId, name: 'Fixture bill', amount: 10, dueDate: '2026-12-03', isPaid: false, recurring: 'none' } },
  });
  const extra = { '@/lib/financial-lock': load('lib/financial-lock.ts', db) };
  assert.equal((await load('app/api/bills/[id]/pay/route.ts', db, extra).POST(request({ wallet: 'cash' }), params('bill'))).status, 200);
  const paidTransactionId = db.get(p('bills/bill/paidTransactionId'));
  const edit = await load('app/api/bills/[id]/route.ts', db, extra).PATCH(request({ amount: 40, name: 'Edited paid bill' }), params('bill'));
  assert.equal(edit.status, 409);
  assert.equal(db.get(p('bills/bill/amount')), 10);
  assert.equal(db.get(p(`transactions/${paidTransactionId}/amount`)), 10);
});
