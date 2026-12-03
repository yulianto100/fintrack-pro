const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const { load } = require('./route-fixture.cjs');
const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));
const userId = 'fixture-user', depositId = 'fixture-deposit';
const depPath = `users/${userId}/portfolio/deposits/${depositId}`;
const txKey = `deposit_payout_${depositId}`;
const txPath = `users/${userId}/transactions/${txKey}`;
const accountPath = `users/${userId}/walletAccounts/fixture-bank`;
const deposit = { id: depositId, userId, bankName: 'Fixture', nominal: 100, finalValue: 110, totalInterest: 10, maturityDate: '2020-01-01', status: 'matured', targetWallet: 'bank', targetWalletAccountId: 'fixture-bank' };
class Database {
  constructor(d = deposit) {
    this.data = { users: { [userId]: { portfolio: { deposits: d ? { [depositId]: clone(d) } : {} }, transactions: {}, walletAccounts: { 'fixture-bank': { balance: 500, openingBalance: 500 } } } } };
    this.writes = [];
    this.lock = Promise.resolve();
  }
  get(path) { return path.split('/').filter(Boolean).reduce((v,k) => v?.[k], this.data); }
  put(path, value) {
    const keys = path.split('/').filter(Boolean); let current = this.data;
    for (const k of keys.slice(0,-1)) current = current[k] ||= {};
    if (value === null) delete current[keys.at(-1)]; else current[keys.at(-1)] = clone(value);
  }
  ref(path = '') {
    return {
      get: async () => { const v = clone(this.get(path)); return { exists: () => v != null, val: () => v }; },
      set: async value => { this.writes.push([path, clone(value)]); this.put(path,value); },
      update: async updates => { this.writes.push([path, clone(updates)]); for (const [k,v] of Object.entries(updates)) this.put([path,k].filter(Boolean).join('/'),v); },
    };
  }
}
let activeDb, notifications = 0;
const wallet = load('lib/wallet-balance.ts');
const mocks = {
  './firebase-admin': { getAdminDatabase: () => activeDb },
  './notifications-store': { persistNotificationOnce: async () => { notifications++; return 'fixture-notification'; } },
  './wallet-balance': wallet,
  './date-key': load('lib/date-key.ts'),
  './financial-lock': { acquireFinancialLocks: async db => { const prior = db.lock; let release; db.lock = new Promise(r => { release = r; }); await prior; return async () => release(); } },
};
const sourcePath = process.env.PAYOUT_SOURCE || path.resolve(__dirname, '../lib/notifications.ts');
const js = ts.transpileModule(fs.readFileSync(sourcePath,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleObject = { exports: {} };
vm.runInNewContext(js, { exports: moduleObject.exports, require: name => { assert.ok(mocks[name], `Unexpected import ${name}`); return mocks[name]; }, console, Date, Number, Object, Math, Promise }, { filename: sourcePath });
const { payoutMaturedDeposit: payout, checkDepositNotifications: cron } = moduleObject.exports;

test('paid marker survives deletion of payout transaction', async () => {
  const db = new Database({ ...deposit, payoutTransactionId: txKey, maturedAt: '2020-01-01T00:00:00Z' });
  await payout(db,userId,depositId,deposit);
  assert.equal(db.get(txPath), undefined); assert.equal(db.get(accountPath).balance,500); assert.equal(db.writes.length,0);
});
test('each durable marker independently suppresses replay', async () => {
  for (const marker of [{ payoutTransactionId: txKey }, { maturedAt: '2020-01-01T00:00:00Z' }]) {
    const db = new Database({ ...deposit,...marker }); await payout(db,userId,depositId,deposit); assert.equal(db.writes.length,0);
  }
});
test('removed deposit is not recreated by stale caller', async () => {
  const db = new Database(null); await payout(db,userId,depositId,deposit); assert.equal(db.writes.length,0);
});
test('first genuine unpaid payout is atomic and repeated calls are no-ops', async () => {
  const db = new Database(); await payout(db,userId,depositId,deposit);
  assert.equal(db.get(txPath).amount,110); assert.equal(db.get(accountPath).balance,610);
  assert.equal(db.get(depPath).payoutTransactionId,txKey); assert.ok(db.get(depPath).maturedAt);
  assert.equal(db.writes.length,1); assert.equal(db.writes[0][0],'');
  await payout(db,userId,depositId,deposit); assert.equal(db.writes.length,1);
});
test('deleting a newly paid transaction cannot trigger repayment', async () => {
  const db = new Database(); await payout(db,userId,depositId,deposit); db.put(txPath,null);
  await payout(db,userId,depositId,deposit); assert.equal(db.get(txPath),undefined); assert.equal(db.get(accountPath).balance,610); assert.equal(db.writes.length,1);
});
test('concurrent stale callers credit only once', async () => {
  const db = new Database(); await Promise.all(Array.from({length:8},()=>payout(db,userId,depositId,deposit)));
  assert.equal(db.get(accountPath).balance,610); assert.equal(db.writes.length,1);
});
test('existing deterministic transaction backfills durable receipt without credit', async () => {
  const db = new Database(); db.put(txPath,{ id:txKey, amount:110, createdAt:'2020-01-01T00:00:00Z' });
  await payout(db,userId,depositId,deposit);
  assert.equal(db.get(depPath).payoutTransactionId,txKey); assert.equal(db.get(accountPath).balance,500);
  db.put(txPath,null); await payout(db,userId,depositId,deposit); assert.equal(db.get(txPath),undefined);
});
test('unlinked legacy payout requires verification instead of guessing its holding', async () => {
  const db = new Database(); const path = `users/${userId}/transactions/legacy`;
  db.put(path,{ id:'legacy', type:'income', description:'Deposito jatuh tempo: Fixture', amount:110, createdAt:'2020-01-01T00:00:00Z' });
  await assert.rejects(() => payout(db,userId,depositId,deposit), /PAYOUT_REVIEW_REQUIRED/);
  assert.equal(db.get(depPath).payoutTransactionId,undefined); assert.equal(db.get(accountPath).balance,500);
  assert.equal(db.get(`users/${userId}/financialRequests/payout-reviews/deposits/${depositId}`).status,'pending');
});
test('amount is read from current record, not stale argument', async () => {
  const db = new Database({ ...deposit,finalValue:125 }); await payout(db,userId,depositId,deposit); assert.equal(db.get(txPath).amount,125);
});
test('invalid current payout makes no financial writes', async () => {
  const db = new Database({ ...deposit,finalValue:0 }); await payout(db,userId,depositId,deposit); assert.equal(db.writes.length,0);
});
test('future active deposit unchanged across cron calls', async () => {
  activeDb = new Database({ ...deposit,status:'active',maturityDate:'2099-01-01' }); const before=JSON.stringify(activeDb.data), noticesBefore=notifications;
  await cron(); await cron(); assert.equal(JSON.stringify(activeDb.data),before); assert.equal(notifications,noticesBefore);
});
test('daily cron respects receipt after deleted payout row', async () => {
  activeDb = new Database({ ...deposit,payoutTransactionId:txKey,maturedAt:'2020-01-01T00:00:00Z' });
  await cron(); await cron(); assert.equal(activeDb.writes.length,0); assert.equal(activeDb.get(txPath),undefined);
});
