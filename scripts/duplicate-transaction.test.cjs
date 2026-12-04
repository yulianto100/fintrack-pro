const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { load, Database } = require('./route-fixture.cjs');
const draft = { type: 'expense', amount: 25000, date: '2026-12-03', description: 'Kopi Pagi', wallet: 'cash', paymentMethod: 'wallet' };
const stored = { ...draft, id: 'existing' };
function find(rows, value = draft, excludedId) {
  return load('lib/duplicate-transaction.ts', new Database({})).findDuplicateTransaction(rows, value, excludedId);
}
function saveHandler(context) {
  const file = 'components/transactions/TransactionModal.tsx';
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleSave') found = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return vm.runInNewContext(ts.transpileModule(found.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
}

test('duplicate warning matches same date, amount, normalized description and funding source', () => {
  assert.equal(find([{ ...stored, description: '  KOPI   PAGI ', date: '2026-12-03T12:00:00Z' }]).id, 'existing');
  for (const change of [
    { amount: 26000 }, { date: '2026-12-02' }, { description: 'Kopi Sore' },
    { type: 'income' }, { wallet: 'bank' }, { walletAccountId: 'other' },
    { paymentMethod: 'credit_card', creditCardId: 'card' },
  ]) assert.equal(find([{ ...stored, ...change }]), undefined, JSON.stringify(change));
  assert.equal(find([{ ...stored, type: 'income' }], { ...draft, type: 'income' }).id, 'existing');
});

test('card warning recognizes legacy purchases but never confuses different cards or cash', () => {
  const cardDraft = { ...draft, paymentMethod: 'credit_card', creditCardId: 'card' };
  assert.equal(find([{ ...stored, type: 'credit_expense', creditCardId: 'card', wallet: 'bank' }], cardDraft).id, 'existing');
  assert.equal(find([{ ...stored, paymentMethod: 'credit_card', creditCardId: 'card' }], cardDraft).id, 'existing');
  assert.equal(find([{ ...stored, type: 'credit_expense', creditCardId: 'other' }], cardDraft), undefined);
  assert.equal(find([stored], cardDraft), undefined);
});

test('empty descriptions, invalid amounts, transfers, domain rows and the saved retry row do not warn', () => {
  for (const change of [{ description: '' }, { description: '  ' }, { amount: 0 }, { amount: NaN }, { amount: Infinity }, { type: 'transfer' }])
    assert.equal(find([{ ...stored, ...change }], { ...draft, ...change }), undefined);
  for (const change of [{ tags: ['bill'] }, { tags: ['investasi'] }, { tags: ['credit_card_payment'] }, { categoryId: 'credit_card_payment' }, { loanId: 'loan' }, { isExternalTransfer: true }])
    assert.equal(find([{ ...stored, ...change }]), undefined);
  assert.equal(find([stored], draft, 'existing'), undefined);
  assert.equal(find([]), undefined);
});

for (const acknowledged of [false, true]) test(`save ${acknowledged ? 'continues after' : 'stops before'} duplicate acknowledgement`, async () => {
  let writes = 0, closed = false;
  const messages = [];
  const createdTransactionIdRef = { current: '' };
  const save = saveHandler({
    type: 'expense', transferMode: 'internal', getRawAmount: () => 25000, categoryId: 'food',
    isEdit: false, isSplit: false, duplicate: stored, duplicateAcknowledged: acknowledged,
    isCCPaymentEdit: false, paymentMethod: 'wallet', creditCards: [], creditCardId: '',
    wallet: 'cash', walletAccountId: '', toWallet: 'bank', toWalletAccountId: '',
    description: 'Kopi Pagi', date: '2026-12-03', tags: [], capitalizeWords: s => s,
    setSaving() {}, addTransaction: async () => { writes++; return { id: 'created' }; },
    addRequestIdRef: { current: 'same-intent' }, createdTransactionIdRef,
    attachment: {}, categories: [], learnCategoryMapping() {}, isRecurring: false,
    onClose() { closed = true; }, toast: { error: m => messages.push(m) },
  });
  await save();
  assert.equal(writes, acknowledged ? 1 : 0);
  assert.equal(closed, acknowledged);
  if (acknowledged) assert.equal(createdTransactionIdRef.current, 'created');
  else assert.ok(messages.some(m => m.includes('mirip')));
});
