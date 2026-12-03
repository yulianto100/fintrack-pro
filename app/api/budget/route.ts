import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { isExpenseForSummary } from '@/lib/transaction-rules'
import type { BudgetCategory, BudgetStatus, Transaction } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

function currentMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

// GET /api/budget?month=YYYY-MM — fetch budgets with spent amounts
export async function GET(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const month = new URL(request.url).searchParams.get('month') || currentMonth()

  try {
    const db          = getAdminDatabase()
    // Plain fetch + in-memory month filter — an ordered query needs `.indexOn`
    // on /transactions/date in the RTDB rules, and without it Firebase rejects
    // the whole request with "Index not defined" (this endpoint returned 500
    // for every user). Same pattern as GET /api/transactions.
    const [budgetSnap, txSnap] = await Promise.all([
      db.ref(`users/${userId}/budgets`).get(),
      db.ref(`users/${userId}/transactions`).get(),
    ])

    if (!budgetSnap.exists()) return NextResponse.json({ success: true, data: [] })

    const budgets: BudgetCategory[] = Object.values(budgetSnap.val())
    const monthBudgets = budgets.filter((b) => b.month === month)

    // Compute spent per categoryId for the month
    const spentMap: Record<string, number> = {}
    if (txSnap.exists()) {
      const txs: Transaction[] = Object.values(txSnap.val())
      txs.filter((t) => t.date?.startsWith(month) && isExpenseForSummary(t)).forEach((t) => {
        spentMap[t.categoryId] = (spentMap[t.categoryId] || 0) + t.amount
      })
    }

    const statuses: BudgetStatus[] = monthBudgets.map((b) => {
      const spent   = spentMap[b.categoryId] || 0
      const percent = b.limitAmount > 0 ? (spent / b.limitAmount) * 100 : 0
      return { ...b, spent, percent, remaining: b.limitAmount - spent }
    })

    return NextResponse.json({ success: true, data: statuses })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// POST /api/budget — create or update a budget entry
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const { categoryId, categoryName, categoryIcon, categoryColor, month } = body
    // `!limitAmount` passed the string '0' (truthy) — validate numerically.
    const limitAmount = Number(body.limitAmount)

    if (!isDatabaseKey(categoryId)) return NextResponse.json({ success: false, error: 'Kategori wajib dipilih' }, { status: 400 })
    if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ success: false, error: 'Bulan tidak valid' }, { status: 400 })
    if (!Number.isFinite(limitAmount) || limitAmount <= 0)
      return NextResponse.json({ success: false, error: 'Limit budget tidak valid' }, { status: 400 })

    const db = getAdminDatabase()

    // One budget per (category, month) — the lookup catches legacy random-key
    // entries; new entries use the deterministic key so a double-submit can
    // never create two budgets for the same category+month.
    const existingSnap = await db.ref(`users/${userId}/budgets`).get()
    if (existingSnap.exists()) {
      const budgets: Record<string, BudgetCategory> = existingSnap.val()
      const existing = Object.entries(budgets).find(
        ([, b]) => b.categoryId === categoryId && b.month === month
      )
      if (existing) {
        await db.ref(`users/${userId}/budgets/${existing[0]}`).update({
          limitAmount, categoryName, categoryIcon, categoryColor,
          updatedAt: new Date().toISOString(),
        })
        return NextResponse.json({ success: true })
      }
    }

    const budgetKey = `${month}_${categoryId}`
    const now  = new Date().toISOString()
    const budget: BudgetCategory = {
      id: budgetKey, userId, categoryId, categoryName, categoryIcon, categoryColor,
      limitAmount, month, createdAt: now, updatedAt: now,
    }
    await db.ref(`users/${userId}/budgets/${budgetKey}`).set(budget)
    return NextResponse.json({ success: true, data: budget }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// DELETE /api/budget?id=xxx
export async function DELETE(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const id = new URL(request.url).searchParams.get('id')
  if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    await db.ref(`users/${userId}/budgets/${id}`).remove()
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
