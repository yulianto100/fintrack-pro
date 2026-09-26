import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

function billDedupeKey(id, days) {
  return `bill_${id}_${days < 0 ? 'overdue' : `d${days}`}`
}

test('bill date rejects malformed and impossible calendar dates', () => {
  assert.equal(validDate('2026-02-28'), true)
  assert.equal(validDate('2026-02-29'), false)
  assert.equal(validDate('2026-02-30'), false)
  assert.equal(validDate('abc'), false)
})

test('overdue bills share one stable dedupe key across overdue age', () => {
  assert.equal(billDedupeKey('bill-1', -1), 'bill_bill-1_overdue')
  assert.equal(billDedupeKey('bill-1', -30), 'bill_bill-1_overdue')
  assert.notEqual(billDedupeKey('bill-1', 0), billDedupeKey('bill-1', 1))
})

test('cron auth contract is fail-closed when secret is absent', () => {
  const accepts = (secret, header) => Boolean(secret) && header === `Bearer ${secret}`
  assert.equal(accepts('', 'Bearer undefined'), false)
  assert.equal(accepts(undefined, 'Bearer undefined'), false)
  assert.equal(accepts('test-secret', 'Bearer wrong'), false)
  assert.equal(accepts('test-secret', 'Bearer test-secret'), true)
})

test('wallet balance helper counts ledger directions once and scopes account IDs', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-balance-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/wallet-balance.ts', 'lib/transaction-rules.ts', 'types/index.ts',
      '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
      '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { calculateWalletBalance, inferOpeningBalance } = require(join(output, 'lib/wallet-balance.js'))
    const tx = [
      { type: 'income', amount: 100, wallet: 'bank', walletAccountId: 'a' },
      { type: 'expense', amount: 20, wallet: 'bank', walletAccountId: 'a' },
      { type: 'transfer', amount: 30, wallet: 'bank', walletAccountId: 'a', toWallet: 'bank', toWalletAccountId: 'b' },
      { type: 'transfer', amount: 5, wallet: 'bank', walletAccountId: 'b', toWallet: 'bank', toWalletAccountId: 'a' },
      { type: 'credit_expense', amount: 999, wallet: 'bank', walletAccountId: 'a' },
    ]
    assert.equal(calculateWalletBalance(tx, 'bank', 'a'), 55)
    assert.equal(calculateWalletBalance(tx, 'bank', 'b'), 25)
    assert.equal(calculateWalletBalance(tx, 'bank', 'a', 500), 555)
    assert.equal(inferOpeningBalance(tx, 'bank', 'a', { balance: 555 }), 500)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('period advancement clamps end-of-month and uses scheduled date', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-date-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/date-key.ts', '--module', 'commonjs', '--target', 'es2022',
      '--skipLibCheck', '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { advanceDateKey } = require(join(output, 'lib/date-key.js'))
    assert.equal(advanceDateKey('2025-01-31', 'monthly'), '2025-02-28')
    assert.equal(advanceDateKey('2024-01-31', 'monthly'), '2024-02-29')
    assert.equal(advanceDateKey('2024-02-29', 'yearly'), '2025-02-28')
    assert.equal(advanceDateKey('2026-09-01', 'weekly'), '2026-09-08')
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('ensureOpeningBalance tolerates the optimistic null pass and rejects only unknown accounts', async () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-opening-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/wallet-balance.ts', 'lib/transaction-rules.ts', 'types/index.ts',
      '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
      '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { ensureOpeningBalance } = require(join(output, 'lib/wallet-balance.js'))

    // Faithful mini fake of the admin RTDB transaction protocol: the callback
    // runs once with null (optimistic pass); a non-undefined result is sent as
    // a compare-and-set against the server value, retrying the callback with
    // the real data. Returning undefined aborts.
    const fakeDb = (user) => {
      const state = { user: user ?? null }
      const snapshot = () => ({
        val: () => state.user,
        child: (path) => {
          let cur = state.user
          for (const part of path.split('/')) cur = cur?.[part]
          return { val: () => (cur === undefined ? null : cur) }
        },
      })
      return {
        ref: () => ({
          transaction: async (fn) => {
            const first = fn(null)
            if (first === undefined) return { committed: false, snapshot: snapshot() }
            if (state.user !== null) {
              const second = fn(structuredClone(state.user))
              if (second === undefined) return { committed: false, snapshot: snapshot() }
              if (second !== null) state.user = second
              return { committed: true, snapshot: snapshot() }
            }
            if (first !== null) state.user = first
            return { committed: true, snapshot: snapshot() }
          },
        }),
      }
    }

    // Valid account whose openingBalance is already set — this exact case threw
    // "Akun wallet tidak valid" in production before the null-pass guard.
    const withOpening = fakeDb({ walletAccounts: { a1: { id: 'a1', type: 'bank', balance: 1000, openingBalance: 250 } }, transactions: {} })
    assert.equal(await ensureOpeningBalance(withOpening, 'u', 'bank', 'a1'), 250)

    // Valid account without openingBalance — inferred from balance, then stored.
    const withoutOpening = fakeDb({ walletAccounts: { a1: { id: 'a1', type: 'bank', balance: 1000 } }, transactions: {} })
    assert.equal(await ensureOpeningBalance(withoutOpening, 'u', 'bank', 'a1'), 1000)

    // Unknown account and wallet-type mismatch must still abort.
    await assert.rejects(() => ensureOpeningBalance(fakeDb({ walletAccounts: {}, transactions: {} }), 'u', 'bank', 'nope'), /Akun wallet tidak valid/)
    await assert.rejects(() => ensureOpeningBalance(fakeDb({ walletAccounts: { a1: { id: 'a1', type: 'ewallet' } }, transactions: {} }), 'u', 'bank', 'a1'), /Akun wallet tidak valid/)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('deposit rules accept zero interest and reject only non-numeric/negative values', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-deposit-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/deposit-rules.ts', '--module', 'commonjs', '--target', 'es2022',
      '--skipLibCheck', '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { checkDepositNominal, checkDepositRate, checkDepositTenor } = require(join(output, 'lib/deposit-rules.js'))

    // Bunga 0% must be accepted — the round-10 `<= 0` guard rejected it and
    // every zero-interest deposit failed with "Gagal menambahkan deposito".
    assert.equal(checkDepositRate('0').ok, true)
    assert.equal(checkDepositRate(0).ok, true)
    assert.equal(checkDepositRate('5.25').ok, true)
    assert.equal(checkDepositRate('-1').ok, false)
    assert.equal(checkDepositRate('').ok, false)
    assert.equal(checkDepositRate('abc').ok, false)

    assert.equal(checkDepositNominal('2500000').ok, true)
    assert.equal(checkDepositNominal('0').ok, false)
    assert.equal(checkDepositNominal('abc').ok, false)
    assert.equal(checkDepositNominal('').ok, false)

    assert.equal(checkDepositTenor('1').ok, true)
    assert.equal(checkDepositTenor('0').ok, false)
    assert.equal(checkDepositTenor('abc').ok, false)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})


test('editing a transaction validates balance against the ledger without the edited row', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-edit-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/wallet-balance.ts', 'lib/transaction-rules.ts', 'types/index.ts',
      '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
      '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { availableBalanceForEdit } = require(join(output, 'lib/wallet-balance.js'))
    // Ledger: 100 in, one 15 expense being edited, one 20 expense staying.
    const tx = [
      { id: 'in',   type: 'income',  amount: 100, wallet: 'bank', walletAccountId: 'a' },
      { id: 'edit', type: 'expense', amount: 15,  wallet: 'bank', walletAccountId: 'a' },
      { id: 'keep', type: 'expense', amount: 20,  wallet: 'bank', walletAccountId: 'a' },
    ]
    // Excluding the edited row: 100 - 20 = 80 available for the new amount.
    assert.equal(availableBalanceForEdit(tx, 'edit', 'bank', 'a'), 80)
    // Editing it to 100 must be rejected (100 > 80); editing to 50 must pass.
    assert.equal(availableBalanceForEdit(tx, 'edit', 'bank', 'a') < 100, true)
    assert.equal(availableBalanceForEdit(tx, 'edit', 'bank', 'a') >= 50, true)
    // Without the exclusion the old amount would inflate availability to 95.
    assert.notEqual(availableBalanceForEdit(tx, 'edit', 'bank', 'a'), 95)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})


test('loan wallet resolves from the account type, not a hardcoded cash default', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-loan-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/loan-rules.ts', 'lib/safe-num.ts', 'types/index.ts',
      '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
      '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { resolveLoanWallet, recalcLoanAfterEdit } = require(join(output, 'lib/loan-rules.js'))

    // The UI sends no `wallet` field — the account type must win. A bank
    // account with the old 'cash' default was the live 500/400 bug.
    assert.equal(resolveLoanWallet(undefined, 'bank'), 'bank')
    assert.equal(resolveLoanWallet(undefined, 'ewallet'), 'ewallet')
    assert.equal(resolveLoanWallet('cash', 'bank'), 'bank')
    // No account (plain cash) → fall back to the body, then 'cash'.
    assert.equal(resolveLoanWallet(undefined, undefined), 'cash')
    assert.equal(resolveLoanWallet('ewallet', undefined), 'ewallet')
    assert.equal(resolveLoanWallet('garbage', undefined), 'cash')

    // Editing the principal recalculates remaining + status.
    const r1 = recalcLoanAfterEdit(1_000_000, 500_000, undefined, '2026-09-26')
    assert.equal(r1.remainingAmount, 500_000)
    assert.equal(r1.status, 'active')
    // Principal lowered to exactly the paid amount → paid.
    const r2 = recalcLoanAfterEdit(500_000, 500_000, undefined, '2026-09-26')
    assert.equal(r2.remainingAmount, 0)
    assert.equal(r2.status, 'paid')
    // Due date in the past → overdue; written_off survives edits.
    const r3 = recalcLoanAfterEdit(1_000_000, 0, '2026-09-01', '2026-09-26')
    assert.equal(r3.status, 'overdue')
    const r4 = recalcLoanAfterEdit(1_000_000, 0, '2026-09-01', '2026-09-26', 'written_off')
    assert.equal(r4.status, 'written_off')
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})


test('deleting a loan collects every ledger transaction tied to it', () => {
  const output = mkdtempSync(join(tmpdir(), 'fintrack-loandel-'))
  try {
    execFileSync('node_modules/.bin/tsc', [
      'lib/loan-rules.ts', 'lib/safe-num.ts', 'types/index.ts',
      '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck',
      '--esModuleInterop', '--outDir', output, '--rootDir', '.',
    ])
    const require = createRequire(import.meta.url)
    const { collectLoanTransactionIds } = require(join(output, 'lib/loan-rules.js'))

    const loan = { transactionId: 'tx-disburse' }
    const payments = {
      p1: { transactionId: 'tx-pay-1' },
      p2: { transactionId: 'tx-pay-2' },
      p3: {},  // legacy payment without a transaction link
    }
    const transactions = {
      'tx-disburse': { loanId: 'loan-1' },
      'tx-pay-1':    { loanId: 'loan-1' },
      'tx-pay-2':    { loanId: 'loan-1' },
      'tx-orphan':   { loanId: 'loan-1' },   // linked only by loanId back-ref
      'tx-writeoff': { loanId: 'loan-1' },
      'tx-other':    { loanId: 'loan-2' },   // another loan — must NOT be deleted
    }
    const ids = collectLoanTransactionIds(loan, 'loan-1', payments, transactions).sort()
    assert.deepEqual(ids, ['tx-disburse', 'tx-orphan', 'tx-pay-1', 'tx-pay-2', 'tx-writeoff'])
    assert.equal(ids.includes('tx-other'), false)

    // No payments / no transactions yet → only the disbursement.
    assert.deepEqual(collectLoanTransactionIds(loan, 'loan-1', null, null), ['tx-disburse'])
    // Dedupe: a tx found via both links appears once.
    const dup = collectLoanTransactionIds({ transactionId: 'x' }, 'l', { p: { transactionId: 'x' } }, { x: { loanId: 'l' } })
    assert.deepEqual(dup, ['x'])
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})
