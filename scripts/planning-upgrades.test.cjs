const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, Database } = require('./route-fixture.cjs');
const moduleOf = file => load(file, new Database({}));
const tx = (id, type, amount, date, extra = {}) => ({ id, type, amount, date, description: id, wallet: 'bank', categoryId: 'food', categoryName: 'Makan', ...extra });

test('bill outlook uses WIB day boundaries, separates overdue and includes 7/30 day edges', () => {
  const { getBillOutlook } = moduleOf('lib/bill-outlook.ts');
  const bills = [
    { id: 'old', dueDate: '2026-12-02', amount: 5 },
    { id: 'today', dueDate: '2026-12-03', amount: 10 },
    { id: 'seven', dueDate: '2026-12-10', amount: 20 },
    { id: 'thirty', dueDate: '2027-01-02', amount: 30 },
    { id: 'later', dueDate: '2027-01-03', amount: 40 },
    { id: 'paid', dueDate: '2026-12-03', amount: 100, isPaid: true },
    { id: 'invalid', dueDate: '2026-02-30', amount: 500 },
    { id: 'badAmount', dueDate: '2026-12-03', amount: -10 },
  ];
  const before = JSON.stringify(bills);
  const result = getBillOutlook(bills, '2026-12-03');
  assert.equal(result.overdue, 5); assert.equal(result.next7, 30); assert.equal(result.next30, 60);
  assert.equal(result.nearest.id, 'today'); assert.equal(result.invalidCount, 2);
  assert.equal(JSON.stringify(bills), before);
  assert.equal(getBillOutlook([], '2026-12-03').nearest, undefined);
});

test('advanced filters combine inclusive dates, amounts, account directions and receipt metadata without bytes', () => {
  const { matchesTransactionFilters } = moduleOf('lib/transaction-filters.ts');
  const row = tx('a', 'expense', 100, '2026-12-03T12:00:00Z', { walletAccountId: 'bank1', attachmentPath: 'receipt.pdf' });
  const filters = { dateFrom: '2026-12-03', dateTo: '2026-12-03', minAmount: 100, maxAmount: 100, walletAccountId: 'bank1', attachment: 'yes' };
  assert.equal(matchesTransactionFilters(row, filters), true);
  for (const change of [{dateFrom:'2026-12-04'}, {dateTo:'2026-12-02'}, {minAmount:101}, {maxAmount:99}, {walletAccountId:'bank2'}, {attachment:'no'}])
    assert.equal(matchesTransactionFilters(row, {...filters,...change}), false);
  assert.equal(matchesTransactionFilters(tx('x','transfer',100,'2026-12-03',{toWalletAccountId:'bank1'}),{walletAccountId:'bank1'}),true);
  assert.equal(matchesTransactionFilters({...row,attachmentPath:undefined,attachmentType:'pdf'}, {attachment:'yes'}),true);
  assert.equal(matchesTransactionFilters({...row,attachmentPath:undefined,attachmentUrl:'data:image/png;base64,fixture'}, {attachment:'yes'}),true);
  assert.equal(matchesTransactionFilters(row,{minAmount:200,maxAmount:100}),false);
});

test('monthly report compares previous month across years, excludes transfers/payments and totals card expenses once', () => {
  const { getMonthlyReport } = moduleOf('lib/monthly-report.ts');
  const rows = [tx('income','income',1000,'2027-01-01'),tx('food','expense',100,'2027-01-02'),
    tx('card','credit_expense',200,'2027-01-03',{categoryId:'travel',categoryName:'Transport'}),
    tx('legacy','expense',50,'2027-01-04',{paymentMethod:'credit_card'}),
    tx('payment','transfer',800,'2027-01-04',{categoryId:'credit_card_payment'}),
    tx('legacyPay','expense',800,'2027-01-04',{tags:['credit_card_payment']}),
    tx('categoryPay','expense',80,'2027-01-04',{categoryId:'credit_card_payment',creditCardId:'card'}),
    tx('previousCategoryPay','expense',80,'2026-12-04',{categoryId:'credit_card_payment',creditCardId:'card'}),
    tx('repay','loan_repayment',500,'2027-01-05'),tx('old','expense',100,'2026-12-20'),
    tx('future','expense',999,'2027-02-01')];
  const r = getMonthlyReport(rows,'2027-01');
  assert.equal(r.income,1000);assert.equal(r.expense,350);assert.equal(r.balance,650);
  assert.equal(r.previousMonth,'2026-12');assert.equal(r.previousExpense,100);assert.equal(r.expenseChange,250);
  assert.equal(r.topCategory.name,'Transport');assert.equal(r.topCategory.amount,200);
  const empty=getMonthlyReport([],'2027-01');assert.equal(empty.topCategory,undefined);assert.equal(empty.expenseChange,null);
});

test('transaction hook applies advanced filters and clearFilters resets them without losing existing filters', () => {
  const rows = [tx('match','expense',100,'2026-12-03',{walletAccountId:'a',attachmentType:'pdf'}),tx('other','expense',200,'2026-12-04')];
  const selected = {minAmount:100,maxAmount:100,dateFrom:'2026-12-03',walletAccountId:'a',attachment:'yes'};
  let state = selected, calls = 0;
  const react = { useState: initial => {
    const n = calls++;
    return [n === 0 ? state : n === 1 ? '' : 'date_desc', n === 0 ? value => {state=value;} : () => {}];
  }, useMemo: fn => fn(), useCallback: fn => fn, useEffect() {} };
  const {useTransactions} = load('hooks/useTransactions.ts',new Database({}),{
    react, '@/hooks/useApiData':{useApiList:()=>({data:rows,loading:false,error:null,refetch(){}})},
    '@/hooks/haptics':{}, '@/lib/haptics':{},
  });
  const result=useTransactions();
  assert.equal(result.transactions.length,1);assert.equal(result.transactions[0].id,'match');
  assert.equal(result.hasActiveFilter,true);
  result.clearFilters();assert.equal(Object.keys(state).length,0);
});

test('monthly and reconciliation UI mask values, expose labels and do not present failed history as zero totals', () => {
  const React=require('react');const {renderToStaticMarkup}=require('react-dom/server');
  const {MonthlyReport}=moduleOf('components/transactions/MonthlyReport.tsx');
  const rows=[tx('income','income',12345,'2026-12-03')];
  const failed=renderToStaticMarkup(React.createElement(MonthlyReport,{transactions:rows,hidden:false,loading:false,error:'HTTP failure'}));
  assert.ok(failed.includes('Laporan tidak tersedia'));assert.ok(!failed.includes('Rp0'));
  const masked=renderToStaticMarkup(React.createElement(MonthlyReport,{transactions:rows,hidden:true,loading:false,error:null}));
  assert.ok(masked.includes('••••••'));assert.ok(!masked.includes('12.345'));
  const {BalanceReconciliation}=moduleOf('components/account/BalanceReconciliation.tsx');
  const hidden=renderToStaticMarkup(React.createElement(BalanceReconciliation,{balance:12345,hidden:true}));
  assert.ok(!hidden.includes('12.345'));assert.ok(!hidden.includes('<input'));
  const unavailable=renderToStaticMarkup(React.createElement(BalanceReconciliation,{balance:12345,hidden:false,unavailable:true}));
  assert.ok(unavailable.includes('Saldo terbaru belum tersedia'));assert.ok(!unavailable.includes('<input'));
  const visible=renderToStaticMarkup(React.createElement(BalanceReconciliation,{balance:12345,hidden:false}));
  assert.ok(visible.includes('Saldo rekening asli'));assert.ok(visible.includes('Tidak menyimpan'));
});

test('reconciliation renders fractional differences without rounding them to zero rupiah', () => {
  const React=require('react');const {renderToStaticMarkup}=require('react-dom/server');
  const {BalanceReconciliation}=load('components/account/BalanceReconciliation.tsx',new Database({}),{
    react:{...React,useState:()=>['10.20',()=>{}]},
  });
  const html=renderToStaticMarkup(React.createElement(BalanceReconciliation,{balance:10.1,hidden:false}));
  assert.ok(html.includes('10,10'));
  assert.ok(html.includes('0,10'));
  assert.ok(!html.includes('lebih tinggi Rp0 dari'));
});

test('reconciliation accepts zero/negative bank balances, rejects blank/invalid, never writes data', () => {
  const { reconcileBalance } = moduleOf('lib/reconcile-balance.ts');
  assert.equal(reconcileBalance('0',10),-10);
  assert.equal(reconcileBalance('-5.50',10),-15.5);
  assert.equal(reconcileBalance('10.20',10.1),0.1);
  for (const value of ['', ' ', 'abc', 'Infinity', '1,000']) assert.equal(reconcileBalance(value,10),null);
  assert.equal(reconcileBalance('10',NaN),null);
});
