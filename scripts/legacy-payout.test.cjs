const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Database, load, userId, request } = require('./route-fixture.cjs');

for (const scope of ['deposits', 'sbn']) {
  const prefix = scope === 'deposits' ? 'deposit' : 'sbn';
  const description = scope === 'deposits' ? 'Deposito jatuh tempo: Fixture' : 'SBN jatuh tempo: ORI-FIXTURE';
  const holding = scope === 'deposits'
    ? { id: 'new', userId, bankName: 'Fixture', nominal: 100, finalValue: 110, status: 'matured', maturityDate: '2020-01-01' }
    : { id: 'new', userId, seri: 'ORI-FIXTURE', nominal: 100, totalFinal: 110, status: 'matured', maturityDate: '2020-01-01' };
  const helper = scope === 'deposits' ? 'payoutMaturedDeposit' : 'payoutMaturedSBN';
  const path = relative => `users/${userId}/${relative}`;

  test(`${scope}: unlinked legacy payout requires review, never assigns a receipt or credits`, async () => {
    const db = new Database({ portfolio: { [scope]: { new: holding, sibling: { ...holding, id: 'sibling' } } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description, createdAt: '2020-01-01T00:00:00Z' } } });
    const before = JSON.stringify(db.data);
    const notifications = [];
    const exports = load('lib/notifications.ts', db, { '@/lib/notifications-store': {
      persistNotificationOnce: async (uid, key, draft) => { notifications.push({ uid, key, draft }); return 'notice'; },
    } });
    for (let i = 0; i < 2; i++) await assert.rejects(() => exports[helper](db, userId, 'new', holding), /PAYOUT_REVIEW_REQUIRED/);
    assert.equal(JSON.stringify({ users: { [userId]: { portfolio: db.get(path('portfolio')), transactions: db.get(path('transactions')) } } }), before);
    assert.equal(db.get(path(`financialRequests/payout-reviews/${scope}/new/status`)), 'pending');
    assert.equal(db.writes, 0);
    assert.equal(notifications.length, 2);
    assert.equal(notifications[0].key, notifications[1].key);
    assert.equal(notifications[0].uid, userId);
    assert.match(notifications[0].draft.message, /verifikasi/i);
  });

  test(`${scope}: notification failure cannot turn ambiguous legacy payout into payment`, async () => {
    const db = new Database({ portfolio: { [scope]: { new: holding } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
    const exports = load('lib/notifications.ts', db, { '@/lib/notifications-store': { persistNotificationOnce: async () => { throw new Error('fixture notification failure'); } } });
    await assert.rejects(() => exports[helper](db, userId, 'new', holding), /PAYOUT_REVIEW_REQUIRED/);
    assert.equal(db.get(path(`financialRequests/payout-reviews/${scope}/new/status`)), 'pending');
    assert.equal(db.get(path(`portfolio/${scope}/new/payoutTransactionId`)), undefined);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
  });

  test(`${scope}: browser never announces payment on review-required response`, async () => {
    const fs = require('node:fs'); const ts = require('typescript'); const vm = require('node:vm');
    const file = scope === 'deposits' ? 'app/(dashboard)/portfolio/deposito/page.tsx' : 'app/(dashboard)/portfolio/sbn/page.tsx';
    const text = fs.readFileSync(file, 'utf8'); const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === (scope === 'deposits' ? 'DepositoPage' : 'SBNPage'));
    const node = component.body.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(ast) === 'autoCompleteMatured'));
    const successes = []; const errors = [];
    const fn = vm.runInNewContext(ts.transpileModule(node.getFullText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + '\nautoCompleteMatured', {
      useCallback: fn => fn, refetch() {}, Date, formatCurrency: value => String(value), WALLET_OPTS: [],
      fetch: async () => ({ ok: false, status: 409, json: async () => ({ success: false, code: 'PAYOUT_REVIEW_REQUIRED', error: 'Perlu verifikasi' }) }),
      toast: { success: (...args) => successes.push(args), error: (...args) => errors.push(args) }, window: { dispatchEvent() {} }, CustomEvent: class {},
    });
    await fn([{ ...holding, status: 'active', percentComplete: 100 }]);
    assert.equal(successes.length, 0); assert.ok(errors.some(args => args[0].includes('verifikasi')));
  });

  test(`${scope}: unresolved review still blocks repayment if the ambiguous row is later deleted`, async () => {
    const db = new Database({ portfolio: { [scope]: { new: holding } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
    const exports = load('lib/notifications.ts', db);
    await assert.rejects(() => exports[helper](db, userId, 'new', holding), /PAYOUT_REVIEW_REQUIRED/);
    db.put(path('transactions/legacy'), null);
    await assert.rejects(() => exports[helper](db, userId, 'new', holding), /PAYOUT_REVIEW_REQUIRED/);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
    assert.equal(db.get(path(`portfolio/${scope}/new/payoutTransactionId`)), undefined);
  });

  test(`${scope}: own deterministic payout backfills marker without credit and survives deletion`, async () => {
    const txKey = `${prefix}_payout_new`;
    const db = new Database({ portfolio: { [scope]: { new: holding } },
      transactions: { [txKey]: { id: txKey, type: 'income', amount: 110, createdAt: '2020-01-01T00:00:00Z' } } });
    const exports = load('lib/notifications.ts', db);
    await exports[helper](db, userId, 'new', holding);
    assert.equal(db.get(path(`portfolio/${scope}/new/payoutTransactionId`)), txKey);
    db.put(path(`transactions/${txKey}`), null);
    await exports[helper](db, userId, 'new', holding);
    assert.equal(db.get(path(`transactions/${txKey}`)), undefined);
    assert.equal(db.writes, 1);
  });

  test(`${scope}: PATCH reports review required instead of a false payout success`, async () => {
    const db = new Database({ portfolio: { [scope]: { new: holding } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
    const route = load(`app/api/portfolio/${scope}/route.ts`, db);
    const result = await route.PATCH(request({ id: 'new', status: 'matured' }));
    assert.equal(result.status, 409);
    assert.equal(result.data.code, 'PAYOUT_REVIEW_REQUIRED');
    assert.equal(db.get(path(`portfolio/${scope}/new/payoutTransactionId`)), undefined);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
  });
}
