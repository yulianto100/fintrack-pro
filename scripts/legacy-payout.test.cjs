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

  test(`${scope}: review-required PATCH preserves an active holding and its asset value`, async () => {
    const active = { ...holding, status: 'active', notes: 'unchanged' };
    const db = new Database({ portfolio: { [scope]: { new: active } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured', notes: 'must not commit' }));
    assert.equal(result.status, 409);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
  });

  test(`${scope}: failed review storage returns an error without changing the holding`, async () => {
    const active = { ...holding, status: 'active' };
    const db = new Database({ portfolio: { [scope]: { new: active } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
    const originalRef = db.ref.bind(db);
    db.ref = (relative = '') => {
      const ref = originalRef(relative);
      if (relative.includes('/financialRequests/payout-reviews/')) ref.set = async () => { throw new Error('fixture review storage failure'); };
      return ref;
    };
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured' }));
    assert.ok(result.status >= 400, JSON.stringify(result));
    assert.equal(result.data.success, false);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
    assert.equal(db.get(path(`financialRequests/payout-reviews/${scope}/new`)), undefined);
  });

  test(`${scope}: a genuine maturity PATCH applies financial edits to the same payout`, async () => {
    const active = { ...holding, status: 'active', startDate: '2020-01-01', tenorMonths: 12,
      ...(scope === 'deposits' ? { interestRate: 12 } : { annualRate: 12, taxRate: 10 }) };
    const db = new Database({ portfolio: { [scope]: { new: active } }, transactions: {} });
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured', nominal: 200, notes: 'updated' }));
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(db.get(path(`portfolio/${scope}/new/status`)), 'matured');
    assert.equal(db.get(path(`portfolio/${scope}/new/nominal`)), 200);
    assert.equal(db.get(path(`portfolio/${scope}/new/notes`)), 'updated');
    assert.ok(Math.abs(db.get(path(`transactions/${prefix}_payout_new/amount`)) - (scope === 'deposits' ? 219.2 : 221.6)) < 1e-9);
  });

  test(`${scope}: renaming or changing financial fields cannot hide the stored legacy candidate`, async () => {
    for (const edits of [scope === 'deposits' ? { bankName: 'Renamed' } : { seri: 'RENAMED' }, { nominal: 200 }]) {
      const active = { ...holding, status: 'active', startDate: '2020-01-01', tenorMonths: 12,
        ...(scope === 'deposits' ? { interestRate: 12 } : { annualRate: 12, taxRate: 10 }) };
      const db = new Database({ portfolio: { [scope]: { new: active } },
        transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description } } });
      const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured', ...edits }));
      assert.equal(result.status, 409, JSON.stringify(edits));
      assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
      assert.equal(db.get(path(`financialRequests/payout-reviews/${scope}/new/status`)), 'pending');
      assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
    }
  });

  test(`${scope}: a legacy candidate matching the proposed value also requires review`, async () => {
    const active = { ...holding, status: 'active' };
    const renamedDescription = scope === 'deposits' ? 'Deposito jatuh tempo: Renamed' : 'SBN jatuh tempo: RENAMED';
    const db = new Database({ portfolio: { [scope]: { new: active } },
      transactions: { legacy: { id: 'legacy', type: 'income', amount: 110, description: renamedDescription } } });
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured',
      ...(scope === 'deposits' ? { bankName: 'Renamed' } : { seri: 'RENAMED' }) }));
    assert.equal(result.status, 409);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.equal(db.get(path(`transactions/${prefix}_payout_new`)), undefined);
  });

  test(`${scope}: failed payout commit leaves an active holding unchanged`, async () => {
    const active = { ...holding, status: 'active' };
    const db = new Database({ portfolio: { [scope]: { new: active } }, transactions: {} });
    db.failAt = 1;
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured' }));
    assert.ok(result.status >= 400);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.deepEqual(db.get(path('transactions')), {});
  });

  test(`${scope}: invalid current payout cannot report a successful maturity`, async () => {
    const active = { ...holding, status: 'active', ...(scope === 'deposits' ? { finalValue: 0 } : { totalFinal: 0 }) };
    const db = new Database({ portfolio: { [scope]: { new: active } }, transactions: {} });
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db).PATCH(request({ id: 'new', status: 'matured' }));
    assert.ok(result.status >= 400);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.deepEqual(db.get(path('transactions')), {});
  });

  test(`${scope}: busy ledger never reports a confirmed payout`, async () => {
    const active = { ...holding, status: 'active' };
    const db = new Database({ portfolio: { [scope]: { new: active } }, transactions: {} });
    const result = await load(`app/api/portfolio/${scope}/route.ts`, db, {
      '@/lib/financial-lock': { acquireFinancialLocks: async () => null },
    }).PATCH(request({ id: 'new', status: 'matured' }));
    assert.ok(result.status >= 400);
    assert.deepEqual(db.get(path(`portfolio/${scope}/new`)), active);
    assert.deepEqual(db.get(path('transactions')), {});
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
