import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export const MAX_BACKUP_BYTES = 3 * 1024 * 1024
const NODES = ['walletAccounts', 'creditCards', 'categories', 'transactions', 'portfolio', 'loans', 'loanPayments',
  'bills', 'budgets', 'goals', 'recurringTransactions', 'netWorthHistory', 'financialRequests',
  'importFingerprints', 'importLogs', 'notifications', 'notificationIndex'] as const
const PORTFOLIO = ['deposits', 'sbn', 'gold', 'stocks', 'reksadana', 'currencies']
const REQUESTS = ['external-transfer', 'investment-purchases', 'investment-sales', 'payout-reviews', 'transaction-splits']
type RecordData = Record<string, unknown>
export type FinancialData = Record<string, RecordData>
export interface FinancialBackup {
  format: 'finuvo-financial-backup'
  schemaVersion: 1
  ownerId: string
  createdAt: string
  data: FinancialData
  signature: string
}

export class BackupError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}
function object(value: unknown): value is RecordData {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function validKey(key: string) {
  if (!key || /[.#$\[\]/\u0000-\u001f\u007f]/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key))
    throw new BackupError('Kunci/path backup tidak valid')
}
function canonical(value: unknown, owner?: string, depth = 0): string {
  if (depth > 24) throw new BackupError('Struktur backup terlalu dalam')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonical(item, owner, depth + 1)).join(',')}]`
  if (!object(value)) throw new BackupError('Nilai backup bukan JSON yang valid')
  return `{${Object.keys(value).sort().map(key => {
    validKey(key)
    if (key === 'userId' && owner && value[key] !== owner) throw new BackupError('Data backup milik akun lain', 403)
    return `${JSON.stringify(key)}:${canonical(value[key], owner, depth + 1)}`
  }).join(',')}}`
}
function map(value: unknown): RecordData {
  if (value === undefined || value === null) return {}
  if (!object(value)) throw new BackupError('Kelompok backup harus berupa object')
  return value
}
function financialData(user: unknown): FinancialData {
  const source = map(user)
  const data: FinancialData = {}
  for (const node of NODES) data[node] = map(source[node])
  data.portfolio = Object.fromEntries(PORTFOLIO.map(scope => [scope, map(data.portfolio[scope])]))
  data.financialRequests = Object.fromEntries(REQUESTS
    .filter(scope => scope !== 'transaction-splits' || data.financialRequests[scope] !== undefined)
    .map(scope => [scope, map(data.financialRequests[scope])]))
  return JSON.parse(canonical(data)) as FinancialData
}
function recordGroups(data: FinancialData): Array<[string, RecordData]> {
  const groups: Array<[string, RecordData]> = []
  for (const node of NODES) {
    if (node === 'portfolio') for (const scope of PORTFOLIO) groups.push([`${node}/${scope}`, map(data[node][scope])])
    else if (node === 'loanPayments') for (const [loan, payments] of Object.entries(data[node])) groups.push([`${node}/${loan}`, map(payments)])
    else if (node === 'financialRequests') {
      for (const scope of REQUESTS) {
        const requests = map(data[node][scope])
        if (scope === 'payout-reviews') for (const [kind, reviews] of Object.entries(requests)) groups.push([`${node}/${scope}/${kind}`, map(reviews)])
        else groups.push([`${node}/${scope}`, requests])
      }
    } else groups.push([node, data[node]])
  }
  return groups
}
function validateReferences(data: FinancialData, owner: string) {
  canonical(data, owner)
  const requireReference = (value: unknown, records: RecordData, label: string) => {
    if (value !== undefined && value !== null && value !== '' && (typeof value !== 'string' || !Object.hasOwn(records, value)))
      throw new BackupError(`Relasi ${label} tidak ditemukan dalam backup`)
  }
  for (const [key, value] of Object.entries(data.transactions)) {
    if (!object(value)) throw new BackupError('Record transaksi tidak valid')
    if (value.id !== undefined && value.id !== key) throw new BackupError('ID transaksi berbeda dari kunci backup')
    requireReference(value.walletAccountId, data.walletAccounts, 'wallet/rekening asal')
    requireReference(value.toWalletAccountId, data.walletAccounts, 'wallet/rekening tujuan')
    requireReference(value.creditCardId, data.creditCards, 'kartu kredit')
    requireReference(value.loanId, data.loans, 'piutang')
  }
  for (const value of Object.values(map(data.portfolio.deposits))) {
    if (!object(value)) throw new BackupError('Record deposito tidak valid')
    requireReference(value.targetWalletAccountId, data.walletAccounts, 'rekening pencairan deposito')
  }
  for (const value of Object.values(data.recurringTransactions)) {
    if (!object(value)) throw new BackupError('Record transaksi berulang tidak valid')
    requireReference(value.walletAccountId, data.walletAccounts, 'rekening transaksi berulang')
  }
  for (const [loan, payments] of Object.entries(data.loanPayments)) {
    requireReference(loan, data.loans, 'piutang pembayaran')
    for (const value of Object.values(map(payments))) {
      if (!object(value)) throw new BackupError('Record cicilan tidak valid')
      requireReference(value.transactionId, data.transactions, 'transaksi cicilan')
      requireReference(value.walletAccountId, data.walletAccounts, 'rekening cicilan')
    }
  }
  for (const value of Object.values(data.loans)) {
    if (!object(value)) throw new BackupError('Record piutang tidak valid')
    requireReference(value.transactionId, data.transactions, 'transaksi piutang')
    requireReference(value.walletAccountId, data.walletAccounts, 'rekening piutang')
  }
  for (const value of Object.values(data.bills)) {
    if (!object(value)) throw new BackupError('Record tagihan tidak valid')
    requireReference(value.paidTransactionId, data.transactions, 'transaksi pembayaran tagihan')
  }
}
function sign(payload: unknown, secret: string) {
  if (!secret) throw new BackupError('Kunci backup server belum tersedia', 503)
  return createHmac('sha256', secret).update('finuvo-financial-backup-v1\0').update(canonical(payload)).digest('hex')
}
function checkSize(value: unknown) {
  if (Buffer.byteLength(canonical(value), 'utf8') > MAX_BACKUP_BYTES) throw new BackupError('Backup melebihi batas 3 MB; file tidak dipotong sebagian', 413)
}

function buildFinancialBackup(user: unknown, ownerId: string, secret: string, createdAt: string): FinancialBackup {
  const data = financialData(user)
  canonical(data, ownerId)
  const payload = { format: 'finuvo-financial-backup' as const, schemaVersion: 1 as const, ownerId, createdAt, data }
  return { ...payload, signature: sign(payload, secret) }
}

export function createFinancialBackup(user: unknown, ownerId: string, secret: string): FinancialBackup {
  const archive = buildFinancialBackup(user, ownerId, secret, new Date().toISOString())
  checkSize(archive)
  return archive
}

export const MAX_DOWNLOAD_BACKUP_BYTES = 32 * 1024 * 1024
export function createDownloadBackup(user: unknown, ownerId: string, secret: string, createdAt: string): Buffer {
  const bytes = Buffer.from(JSON.stringify(buildFinancialBackup(user, ownerId, secret, createdAt)))
  if (bytes.length > MAX_DOWNLOAD_BACKUP_BYTES) throw new BackupError('Arsip melebihi batas unduhan 32 MB; data tidak dipotong', 413)
  return bytes
}

export function verifyFinancialBackup(value: unknown, ownerId: string, secret: string): FinancialBackup {
  if (!object(value) || value.format !== 'finuvo-financial-backup' || value.schemaVersion !== 1)
    throw new BackupError('Format/versi backup tidak didukung')
  if (value.ownerId !== ownerId) throw new BackupError('Backup hanya dapat dipulihkan ke akun asal', 403)
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.signature !== 'string' || !/^[a-f0-9]{64}$/.test(value.signature))
    throw new BackupError('Metadata/tanda tangan backup tidak valid')
  if (Object.keys(value).sort().join(',') !== 'createdAt,data,format,ownerId,schemaVersion,signature') throw new BackupError('Field backup tidak dikenal')
  checkSize(value)
  const { signature, ...payload } = value
  if (!timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(payload, secret), 'hex'))) throw new BackupError('Tanda tangan/signature backup tidak cocok; file berubah')
  const data = financialData(value.data)
  if (canonical(data) !== canonical(value.data)) throw new BackupError('Kelompok backup tidak sesuai schema')
  validateReferences(data, ownerId)
  return { ...value, data } as unknown as FinancialBackup
}

export function financialRevision(user: unknown): string {
  return createHash('sha256').update(canonical(financialData(user))).digest('hex')
}

export function planFinancialRestore(user: unknown, backupData: FinancialData) {
  const current = financialData(user)
  const currentGroups = new Map(recordGroups(current))
  const backupGroups = new Map(recordGroups(backupData))
  const conflicts: string[] = []
  const counts: Record<string, number> = {}
  let missing = 0
  for (const group of new Set([...currentGroups.keys(), ...backupGroups.keys()])) {
    const oldRows = currentGroups.get(group) || {}
    const savedRows = backupGroups.get(group) || {}
    counts[group] = Object.keys(savedRows).length
    for (const [id, value] of Object.entries(oldRows)) {
      if (!Object.hasOwn(savedRows, id) || canonical(value) !== canonical(savedRows[id])) conflicts.push(`${group}/${id}`)
    }
    for (const id of Object.keys(savedRows)) if (!Object.hasOwn(oldRows, id)) missing++
  }
  return { data: backupData, revision: financialRevision(user), conflicts: conflicts.slice(0, 100), missing, counts }
}
