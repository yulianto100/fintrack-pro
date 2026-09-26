import { safeNum } from './safe-num'
import type { Loan, WalletType } from '../types'

/**
 * The funding/destination account's real type is the source of truth for the
 * wallet. The UI sends only `walletAccountId` (no `wallet` field), so the old
 * `wallet = 'cash'` server default made every bank/e-wallet loan abort with
 * 'Akun wallet tidak valid' / 'Tipe akun tidak sesuai'.
 */
export function resolveLoanWallet(bodyWallet: unknown, accountType?: WalletType): WalletType {
  if (accountType === 'cash' || accountType === 'bank' || accountType === 'ewallet') return accountType
  return bodyWallet === 'bank' || bodyWallet === 'ewallet' ? bodyWallet : 'cash'
}

/**
 * Recalculate paid/remaining/status after an edit of the principal.
 * A written-off loan keeps its status; remaining is clamped at 0.
 */
export function recalcLoanAfterEdit(
  principalAmount: number,
  paidAmount: number,
  dueDate: string | undefined,
  todayKey: string,
  currentStatus?: Loan['status'],
): Pick<Loan, 'paidAmount' | 'remainingAmount' | 'status'> {
  const paid = safeNum(paidAmount)
  const remainingAmount = Math.max(0, safeNum(principalAmount) - paid)
  const status: Loan['status'] =
    currentStatus === 'written_off' ? 'written_off'
      : remainingAmount <= 0 ? 'paid'
        : dueDate && dueDate < todayKey ? 'overdue'
          : 'active'
  return { paidAmount: paid, remainingAmount, status }
}
