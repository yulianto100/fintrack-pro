const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { Database, load, userId, request, params } = require('./route-fixture.cjs');
const p = rel => `users/${userId}/${rel}`;
function callback(file, name, context, owner) {
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) { if (!found && ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node.initializer; ts.forEachChild(node, visit); }
  visit(owner ? ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === owner) : ast); assert.ok(found, `${file}: ${name}`);
  return vm.runInNewContext(ts.transpileModule(found.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
}
function declarations(file, names, context) {
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const code = ast.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text)).map(n => n.getFullText(ast)).join('\n');
  return vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + '\n({' + names.join(',') + '})', context);
}
const route = (file, db, globals = {}, extra = {}) => load(file, db, { '@/lib/financial-lock': load('lib/financial-lock.ts', db), ...extra }, globals);
const tx = (id, type, amount, extra = {}) => ({ id, userId, type, amount, wallet: 'cash', date: '2026-12-03', categoryId: 'food', ...extra });
function walletFixture() { return new Database({ locks: {}, transactions: { fund: tx('fund', 'income', 100), old: tx('old', 'income', 20, { wallet: 'bank', walletAccountId: 'bank' }) }, walletAccounts: { bank: { id: 'bank', type: 'bank', openingBalance: 0, balance: 20 }, second: { id: 'second', type: 'bank', openingBalance: 0, balance: 0 } } }); }

for (const scope of ['stocks', 'gold', 'deposits', 'sbn', 'reksadana']) test(`7: ${scope} generic edit and delete respect active ledger lock`, async () => {
  const db = new Database({ portfolio: { [scope]: { asset: { id: 'asset', notes: 'keep' } } } });
  const { acquireFinancialLocks } = load('lib/financial-lock.ts', db);
  const release = await acquireFinancialLocks(db, userId, ['ledger']);
  const handler = route(`app/api/portfolio/${scope}/route.ts`, db);
  assert.equal((await handler.PATCH(request({ id: 'asset', notes: 'new' }))).status, 409);
  assert.equal((await handler.DELETE({ ...request({}), url: 'https://fixture.invalid/api?id=asset' })).status, 409);
  assert.equal(db.get(p(`portfolio/${scope}/asset/notes`)), 'keep');
  await release();
  assert.equal((await handler.PATCH(request({ id: 'asset', notes: 'new' }))).status, 200);
  assert.equal(db.get(p(`portfolio/${scope}/asset/notes`)), 'new');
  assert.equal((await handler.DELETE({ ...request({}), url: 'https://fixture.invalid/api?id=asset' })).status, 200);
  assert.equal(db.get(p(`portfolio/${scope}/asset`)), undefined);
});

test('dashboard wallet update refreshes account balances immediately and removes its listener on cleanup', async () => {
  const file = 'app/(dashboard)/page.tsx';
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' &&
        node.getText(ast).includes("window.addEventListener('fintrack:wallet-updated'")) effect = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(effect);
  const db = new Database({ walletAccounts: { bank: { id: 'bank', type: 'bank', balance: 1000, openingBalance: 1000 } },
    transactions: { expense: tx('expense', 'expense', 200, { wallet: 'bank', walletAccountId: 'bank' }) } });
  const before = JSON.stringify(db.data);
  let listener, txReads = 0, balance = 1000; const requests = [];
  const run = vm.runInNewContext(ts.transpileModule(effect.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, {
    window: {
      addEventListener(name, fn) { assert.equal(name, 'fintrack:wallet-updated'); listener = fn; },
      removeEventListener(name, fn) { assert.equal(name, 'fintrack:wallet-updated'); assert.equal(fn, listener); listener = null; },
    },
    refetchAllTx() { txReads++; },
    refetchWalletAccounts() { requests.push(load('app/api/wallet-accounts/route.ts', db).GET({ url: 'https://fixture.invalid/api/wallet-accounts' }).then(result => { balance = result.data.data[0].balance; })); },
  });
  const cleanup = run(); listener(); await Promise.all(requests);
  assert.equal(txReads, 1); assert.equal(balance, 800); assert.equal(requests.length, 1);
  assert.equal(JSON.stringify(db.data), before);
  cleanup(); assert.equal(listener, null);
});

test('8: cron refuses a schedule edited after its snapshot instead of executing stale amount', async () => {
  const schedule = { userId, type: 'expense', amount: 10, wallet: 'cash', categoryId: 'food', categoryName: 'Food', categoryIcon: 'x', description: 'Fixture', frequency: 'monthly', nextRunDate: '2026-12-03', isActive: true };
  const db = new Database({ transactions: { fund: tx('fund', 'income', 100) }, recurringTransactions: { schedule } });
  const original = db.ref.bind(db); let changed = false;
  db.ref = (path = '') => {
    const ref = original(path);
    if (path === `users/${userId}`) { const transaction = ref.transaction; ref.transaction = async update => { if (!changed) { changed = true; db.put(p('recurringTransactions/schedule/amount'), 50); } return transaction(update); }; }
    return ref;
  };
  const cron = route('app/api/cron/recurring/route.ts', db, { process: { env: { CRON_SECRET: 'fixture' } } });
  assert.equal((await cron.GET({ headers: new Headers({ authorization: 'Bearer fixture' }) })).status, 200);
  assert.equal(db.get(p('transactions/recur_schedule_2026-12-03')), undefined);
  assert.equal(db.get(p('recurringTransactions/schedule/nextRunDate')), '2026-12-03');
  assert.equal((await cron.GET({ headers: new Headers({ authorization: 'Bearer fixture' }) })).status, 200);
  assert.equal(db.get(p('transactions/recur_schedule_2026-12-03/amount')), 50);
});

test('9: attachment upload cannot recreate transaction deleted during file preparation', async () => {
  const db = walletFixture();
  const handler = route('app/api/transactions/[id]/attachment/route.ts', db, {}, { '@/lib/firebase-admin': { getAdminDatabase: () => db, getAdminStorageBucket: () => { throw new Error('fixture unavailable'); } } });
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);
  const result = await handler.POST({ formData: async () => { db.put(p('transactions/old'), null); return { get: () => ({ type: 'image/png', size: bytes.length, arrayBuffer: async () => bytes }) }; } }, params('old'));
  assert.equal(result.status, 409); assert.equal(db.get(p('transactions/old')), undefined);
});

test('10: chat retries reuse one intent key after a lost response', async () => {
  const calls = []; const intent = { current: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }; let attempt = 0;
  const submit = callback('components/transactions/ChatInput.tsx', 'handleSubmit', {
    useCallback: fn => fn, preview: { type: 'expense', amount: 10, description: 'Fixture', date: '2026-12-03', wallet: 'cash', categoryId: 'food' }, categories: [],
    requestIdRef: intent, crypto: { randomUUID: () => 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' }, setSaving() {}, setInput() {}, setPreview() {}, setIsOpen() {}, formatCurrency: String,
    toast: { success() {}, error() {} }, addTransaction: async data => { calls.push(data); if (!attempt++) throw new Error('lost response'); },
  });
  await submit(); await submit();
  assert.equal(calls[0].requestId, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'); assert.equal(calls[1].requestId, calls[0].requestId);
  assert.equal(intent.current, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
});

test('14: latest request wins even if an older same-URL poll finishes last', async () => {
  const pending = []; let state; const requestSequence = { current: 0 }; const urlRef = { current: '/api/fixture' };
  const fetch = callback('hooks/useApiData.ts', 'fetch_', {
    useCallback: fn => fn, urlRef, mountedRef: { current: true }, requestSequence,
    apiFetch: () => new Promise(resolve => pending.push(resolve)), setData: value => { state = value; }, setError() {}, setLoading() {},
  });
  const first = fetch(); const second = fetch(); pending[1](['new']); await second; pending[0](['old']); await first;
  assert.equal(state[0], 'new');
});

test('15: failed bulk rows become visible again instead of remaining optimistically hidden', async () => {
  let hidden; let failedToast = '';
  const handler = callback('app/(dashboard)/transactions/page.tsx', 'handleBulkDelete', {
    useCallback: fn => fn, selectedIds: new Set(['ok', 'failed']), exitSelectionMode() {}, toastConfirm: (text, confirm) => confirm(),
    setOptimisticHiddenIds: value => { hidden = value; }, toast: { success() {}, error: text => { failedToast = text; } }, refetch() {}, refetchReport() {},
    fetch: async () => ({ ok: true, json: async () => ({ success: true, data: { deleted: 1, failed: ['failed'] } }) }),
  });
  handler(); for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(hidden.has('failed'), false); assert.ok(failedToast);
});

test('15: recurring setup failure never announces success or closes the retryable form', async () => {
  const messages = []; let closed = false; const intent = { current: 'same-intent' };
  const save = callback('components/transactions/TransactionModal.tsx', 'handleSave', {
    type: 'expense', transferMode: 'internal', getRawAmount: () => 1, categoryId: 'food', isCCPaymentEdit: false, paymentMethod: 'wallet', isEdit: false,
    isSplit: false, duplicate: undefined, duplicateAcknowledged: false, createdTransactionIdRef: { current: '' },
    creditCards: [], creditCardId: '', setSaving() {}, wallet: 'cash', walletAccountId: '', description: '', date: '2026-12-03', toWallet: 'bank', toWalletAccountId: '', tags: [],
    addTransaction: async () => ({ id: 'new' }), addRequestIdRef: { current: 'intent' }, attachment: {}, isRecurring: true, recurringFrequency: 'monthly', recurringRequestIdRef: intent,
    categories: [{ id: 'food', name: 'Food', icon: 'x' }], crypto: { randomUUID: () => 'new-intent' }, onClose() { closed = true; }, toast: { success: m => messages.push(m), error: m => messages.push(m) },
    fetch: async () => ({ ok: false, json: async () => ({ success: false, error: 'Fixture rejected' }) }),
  });
  await save(); assert.equal(closed, false); assert.equal(intent.current, 'same-intent');
  assert.ok(messages.includes('Fixture rejected')); assert.ok(!messages.some(m => m.includes('dibuat')));
});

for (const scope of ['deposits', 'sbn']) test(`7: ${scope} maturity refuses financial snapshot changed before payout lock`, async () => {
  const holding = scope === 'deposits'
    ? { id: 'asset', userId, bankName: 'Fixture', nominal: 100, interestRate: 12, tenorMonths: 12, startDate: '2020-01-01', status: 'active' }
    : { id: 'asset', userId, seri: 'FIXTURE', nominal: 100, annualRate: 12, taxRate: 10, tenorMonths: 12, startDate: '2020-01-01', status: 'active' };
  const db = new Database({ portfolio: { [scope]: { asset: holding } }, transactions: {} });
  const original = db.ref.bind(db); let changed = false;
  db.ref = (path = '') => { const ref = original(path); if (path === p(`portfolio/${scope}/asset`)) { const get = ref.get; ref.get = async () => {
    const snap = await get(); const frozen = snap.val(); if (!changed) { changed = true; db.put(path + '/' + (scope === 'deposits' ? 'interestRate' : 'annualRate'), 24); } return { ...snap, val: () => frozen };
  }; } return ref; };
  const result = await route(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'asset', status: 'matured', nominal: 200 }));
  assert.equal(result.status, 409); assert.equal(db.get(p(`portfolio/${scope}/asset/status`)), 'active');
  assert.deepEqual(db.get(p('transactions')), {});
});

for (const [file, body, id] of [
  ['loans', { personName: 'Fixture', principalAmount: 1, loanDate: 'invalid' }],
  ['loans/[id]', { loanDate: '2026-02-30' }, 'loan'],
  ['loans/[id]/payments', { amount: 1, paymentDate: 'invalid' }, 'loan'],
]) test(`19: ${file} rejects invalid calendar dates before financial mutation`, async () => {
  const db = new Database({ locks: {}, transactions: { fund: tx('fund', 'income', 100) }, loans: { loan: { id: 'loan', personName: 'Fixture', principalAmount: 10, paidAmount: 0, remainingAmount: 10, loanDate: '2026-12-01', wallet: 'cash' } } });
  const before = JSON.stringify(db.data.users);
  const handler = route(`app/api/${file}/route.ts`, db); const result = await handler[file === 'loans/[id]' ? 'PATCH' : 'POST'](request(body), params(id || 'loan'));
  assert.equal(result.status, 400); assert.equal(JSON.stringify(db.data.users), before);
});

test('16: SBN edits reject negative principal and store parsed numeric fields', async () => {
  const db = new Database({ locks: {}, portfolio: { sbn: { asset: { id: 'asset', nominal: 100, annualRate: 6, taxRate: 10, tenorMonths: 12, startDate: '2026-01-01', status: 'active' } } } });
  const handler = route('app/api/portfolio/sbn/route.ts', db); const before = JSON.stringify(db.data.users);
  assert.equal((await handler.PATCH(request({ id: 'asset', nominal: -100 }))).status, 400); assert.equal(JSON.stringify(db.data.users), before);
  assert.equal((await handler.PATCH(request({ id: 'asset', nominal: '200', annualRate: '6', taxRate: '10', tenorMonths: '12' }))).status, 200);
  for (const field of ['nominal', 'annualRate', 'taxRate', 'tenorMonths']) assert.equal(typeof db.get(p('portfolio/sbn/asset/' + field)), 'number');
});

test('17: bill payment records WIB date at UTC month boundary', async () => {
  const now = Date.parse('2026-12-31T18:30:00Z');
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const db = new Database({ locks: {}, transactions: { fund: tx('fund', 'income', 100) }, bills: { bill: { id: 'bill', name: 'Fixture', amount: 1, dueDate: '2027-01-01', isPaid: false } } });
  const result = await route('app/api/bills/[id]/pay/route.ts', db, { Date: Clock }).POST(request({ wallet: 'cash' }), params('bill'));
  assert.equal(result.status, 200); assert.equal(result.data.data.transaction.date, '2027-01-01'); assert.equal(db.get(p('bills/bill/paidDate')), '2027-01-01');
});

test('13: received loan repayment is positive in account summary and transaction list', () => {
  const rules = load('lib/transaction-rules.ts', new Database({}));
  const row = tx('repayment', 'loan_repayment', 50, { wallet: 'bank', walletAccountId: 'bank', date: new Date().toISOString().slice(0, 10) });
  const { getWalletMonthlySummary } = declarations('app/(dashboard)/akun/page.tsx', ['isCurrentMonth', 'getWalletMonthlySummary'], { Date, Map, safeNumber: Number, ...rules });
  const summary = getWalletMonthlySummary([row], 'bank'); assert.equal(summary.income, 50); assert.equal(summary.expense, 0); assert.equal(summary.net, 50);
  const { getTransactionTone } = declarations('components/account/AccountTransactionList.tsx', ['isInvestmentTransaction', 'getTransactionTone'], { ...rules, ArrowLeftRight: {}, TrendingUp: {}, ArrowDownLeft: {}, ArrowUpRight: {} });
  assert.equal(getTransactionTone(row, 'bank').name, 'income');
});

test('18: a missing stock quote never erases the last known price', async () => {
  let saved;
  const fetchPrices = callback('hooks/usePrices.ts', 'fetch_', {
    useCallback: fn => fn, symbols: ['FIXTURE'], symbolsKey: 'FIXTURE', pricesRef: { current: { FIXTURE: { currentPrice: 120 } } },
    setStockPrices: values => { saved = values; }, setLoading() {}, console: { error() {} },
    fetch: async () => ({ ok: true, json: async () => ({ success: true, data: { FIXTURE: null } }) }),
  }, 'useStockPrices');
  await fetchPrices(); assert.equal(saved.FIXTURE.currentPrice, 120); assert.equal(saved.FIXTURE.isStale, true);
});

test('11–12: revision-bound pages strip struk bytes and retain full account aggregates', async () => {
  const transactions = {};
  for (let i = 0; i < 1101; i++) transactions['t' + String(i).padStart(4, '0')] = tx('t' + String(i).padStart(4, '0'), 'income', 1, { wallet: 'bank', walletAccountId: 'bank', attachmentData: 'A'.repeat(1000) });
  const db = new Database({ transactions, walletAccounts: { bank: { id: 'bank', type: 'bank', openingBalance: 10 } } });
  const handler = route('app/api/transactions/route.ts', db); const rows = []; let cursor = null, summary;
  do {
    const response = await handler.GET({ url: 'https://fixture.invalid/api/transactions?limit=-1&walletAccountId=bank' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '') });
    assert.equal(response.status, 200); assert.ok(response.data.data.length <= 500);
    for (const row of response.data.data) assert.equal(row.attachmentData, undefined);
    rows.push(...response.data.data); cursor = response.data.nextCursor; summary = response.data.summary;
  } while (cursor);
  assert.equal(rows.length, 1101); assert.equal(new Set(rows.map(row => row.id)).size, 1101);
  assert.equal(summary.income, 1101); assert.equal(summary.account.income, 1101);
  const first = await handler.GET({ url: 'https://fixture.invalid/api/transactions?limit=1' });
  db.put(p('transactions/new'), tx('new', 'income', 9));
  const stale = await handler.GET({ url: 'https://fixture.invalid/api/transactions?limit=1&cursor=' + encodeURIComponent(first.data.nextCursor) });
  assert.equal(stale.status, 409);
});

test('11: full-history client follows pages and never publishes a partial changed revision', async () => {
  let attempts = 0;
  const { apiFetch } = declarations('hooks/useApiData.ts', ['apiFetch'], {
    URL, fetch: async url => { attempts++; const parsed = new URL(url, 'https://fixture.invalid');
      if (attempts === 2) return { ok: false, status: 409 };
      return { ok: true, json: async () => parsed.searchParams.has('cursor') ? { data: [{ id: 'b' }], nextCursor: null } : { data: [{ id: 'a' }], nextCursor: 'cursor' } };
    },
  });
  const result = await apiFetch('/api/transactions?limit=-1');
  assert.deepEqual(JSON.parse(JSON.stringify(result)).map(row => row.id), ['a', 'b']); assert.equal(attempts, 4);
});

for (const mode of ['reject', 'non-success']) test(`18 review: failed gold fetch ${mode} retains price but clears live status`, async () => {
  const cached = { antam: { sellPrice: 120, isLive: true } }; let saved, live;
  const fetchPrices = callback('hooks/usePrices.ts', 'fetch_', {
    useCallback: fn => fn, goldPrices: cached, pricesRef: { current: cached },
    setGoldPrices: (value, isLive) => { saved = value; live = isLive; }, console: { error() {} },
    fetch: async () => { if (mode === 'reject') throw new Error('Fixture unavailable'); return { ok: false, json: async () => ({ success: false }) }; },
  }, 'useGoldPrices');
  await fetchPrices(); assert.equal(saved?.antam.sellPrice, 120); assert.equal(saved.antam.isLive, false); assert.equal(live, false);
});

test('12 review: purchase filter runs before card limit even after100 payments', async () => {
  const transactions = { buy: tx('buy', 'credit_expense', 200, { creditCardId: 'card', paymentMethod: 'credit_card', date: '2026-12-01' }) };
  for (let i = 0; i < 100; i++) transactions['pay' + i] = tx('pay' + i, 'transfer', 1, { creditCardId: 'card', categoryId: 'credit_card_payment', tags: ['credit_card_payment'], date: '2026-12-02' });
  const result = await route('app/api/transactions/route.ts', new Database({ transactions })).GET({ url: 'https://fixture.invalid/api/transactions?creditCardId=card&cardPurchases=1&limit=30' });
  assert.equal(result.status, 200); assert.equal(result.data.data.length, 1); assert.equal(result.data.data[0].id, 'buy');
});

for (const method of ['credit_expense', 'legacy']) test(`12–13 review: account summary ignores ${method} card charges carrying old account ID`, async () => {
  const db = new Database({ transactions: { card: tx('card', method === 'legacy' ? 'expense' : 'credit_expense', 20, { wallet: 'bank', walletAccountId: 'bank', creditCardId: 'card', paymentMethod: 'credit_card' }), receipt: tx('receipt', 'loan_repayment', 50, { wallet: 'bank', walletAccountId: 'bank' }) } });
  const result = await route('app/api/transactions/route.ts', db).GET({ url: 'https://fixture.invalid/api/transactions?walletAccountId=bank&limit=1' });
  assert.equal(result.status, 200); assert.equal(result.data.summary.account.income, 50); assert.equal(result.data.summary.account.expense, 0); assert.equal(result.data.summary.account.count, 1);
});

test('15 review: protected bulk recategorization reports failures without a zero-success toast', async () => {
  const successes = [], errors = [];
  const apply = callback('app/(dashboard)/transactions/page.tsx', 'handleApplyBulkCategory', {
    useCallback: fn => fn, selectedIds: new Set(['pay']), setShowBulkCategoryPicker() {}, exitSelectionMode() {}, refetch() {}, refetchReport() {},
    toast: { success: text => successes.push(text), error: text => errors.push(text) },
    fetch: async () => ({ ok: true, json: async () => ({ success: true, data: { updated: 0, failed: ['pay'] } }) }),
  });
  await apply('food'); assert.equal(successes.length, 0); assert.ok(errors.some(text => text.includes('1')));
});

test('6: transaction editor sends explicit null for cleared wallet IDs', async () => {
  let sent;
  const save = callback('components/transactions/TransactionModal.tsx', 'handleSave', {
    type: 'income', transferMode: 'internal', getRawAmount: () => 20, categoryId: 'food', isCCPaymentEdit: false, paymentMethod: 'wallet', isEdit: true, isSplit: false,
    transaction: { id: 'old' }, creditCards: [], creditCardId: '', setSaving() {}, wallet: 'cash', walletAccountId: '', description: '', date: '2026-12-03', toWallet: 'bank', toWalletAccountId: '', tags: [],
    updateTransaction: async (id, data) => { sent = JSON.parse(JSON.stringify(data)); return { id }; }, attachment: {}, isRecurring: false, onClose() {}, toast: { error() {} },
  });
  await save(); assert.equal(sent.walletAccountId, null); assert.equal(sent.toWalletAccountId, null);
});

test('6: income account moves validate effective pair and preserve omitted partial fields', async () => {
  const db = walletFixture(); const handler = route('app/api/transactions/[id]/route.ts', db);
  const before = JSON.stringify(db.data.users);
  assert.equal((await handler.PATCH(request({ wallet: 'cash' }), params('old'))).status, 400);
  assert.equal(JSON.stringify(db.data.users), before);
  assert.equal((await handler.PATCH(request({ description: 'Renamed' }), params('old'))).status, 200);
  assert.equal(db.get(p('transactions/old/walletAccountId')), 'bank');
  assert.equal((await handler.PATCH(request({ wallet: 'cash', walletAccountId: null }), params('old'))).status, 200);
  const { calculateWalletBalance } = load('lib/wallet-balance.ts', db);
  const rows = Object.values(db.get(p('transactions')));
  assert.equal(calculateWalletBalance(rows, 'cash'), 120); assert.equal(calculateWalletBalance(rows, 'bank', 'bank'), 0);
});
