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
