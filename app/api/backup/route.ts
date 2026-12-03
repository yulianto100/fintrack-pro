import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { consumeRateLimit } from '@/lib/rate-limit'
import { BackupError, MAX_BACKUP_BYTES, createFinancialBackup, verifyFinancialBackup, planFinancialRestore } from '@/lib/financial-backup'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const privateHeaders = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' }

async function identity() {
  const session = await getServerSession(authOptions)
  const id = session?.user?.id
  return id && id !== 'undefined' && id !== 'null' ? id : null
}
function failure(error: unknown) {
  if (error instanceof BackupError) return NextResponse.json({ success: false, error: error.message }, { status: error.status, headers: privateHeaders })
  console.error('[financial backup]', error instanceof Error ? error.message : 'unknown failure')
  return NextResponse.json({ success: false, error: 'Backup/pemulihan tidak dapat diselesaikan' }, { status: 500, headers: privateHeaders })
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') || 0) > MAX_BACKUP_BYTES + 65536)
    throw new BackupError('File backup terlalu besar', 413)
  const reader = request.body?.getReader()
  if (!reader) throw new BackupError('Body backup tidak tersedia')
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > MAX_BACKUP_BYTES + 65536) { await reader.cancel(); throw new BackupError('File backup terlalu besar', 413) }
    chunks.push(value)
  }
  let data: unknown
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new BackupError('File bukan JSON backup yang valid') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BackupError('Body backup tidak valid')
  return data as Record<string, unknown>
}

export async function GET() {
  try {
    const userId = await identity()
    if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: privateHeaders })
    if (!await consumeRateLimit('backup-export', userId, 5, 60_000)) throw new BackupError('Terlalu banyak permintaan backup; coba lagi nanti', 429)
    const snapshot = await getAdminDatabase().ref(`users/${userId}`).get()
    const archive = createFinancialBackup(snapshot.val(), userId, process.env.NEXTAUTH_SECRET || '')
    return NextResponse.json(archive, { headers: { ...privateHeaders,
      'Content-Disposition': `attachment; filename="finuvo-financial-backup-${archive.createdAt.slice(0, 10)}.json"`,
    } })
  } catch (error) { return failure(error) }
}

export async function POST(request: Request) {
  try {
    const userId = await identity()
    if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: privateHeaders })
    const allowedOrigin = new URL(process.env.NEXTAUTH_URL || request.url).origin
    if (request.headers.get('origin') !== allowedOrigin)
      throw new BackupError('Origin pemulihan tidak diizinkan', 403)
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
      throw new BackupError('Body harus application/json')
    const body = await readBody(request)
    if (body.action !== 'preview' && body.action !== 'restore') throw new BackupError('Aksi backup tidak valid')
    const archive = verifyFinancialBackup(body.backup, userId, process.env.NEXTAUTH_SECRET || '')
    const db = getAdminDatabase()
    const userRef = db.ref(`users/${userId}`)
    if (body.action === 'preview') {
      const snapshot = await userRef.get()
      const { data: _data, ...preview } = planFinancialRestore(snapshot.val(), archive.data)
      return NextResponse.json({ success: true, data: preview }, { headers: privateHeaders })
    }
    if (body.confirmation !== 'PULIHKAN' || typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision))
      throw new BackupError('Preview dan konfirmasi PULIHKAN wajib sebelum pemulihan')
    if (!await consumeRateLimit('backup-restore', userId, 5, 60_000)) throw new BackupError('Terlalu banyak percobaan pemulihan', 429)
    const release = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!release) throw new BackupError('Ledger sedang diproses; ulangi preview', 409)
    try {
      let restored = 0
      const result = await userRef.transaction((current) => {
        if (current === null) return current
        if (current.profile?.id !== userId && !(typeof current.auth?.passwordHash === 'string' && current.auth.passwordHash)) return undefined
        const plan = planFinancialRestore(current, archive.data)
        if (plan.revision !== body.revision || plan.conflicts.length) return undefined
        restored = plan.missing
        if (!restored) return current
        return { ...current, ...plan.data,
          portfolio: { ...(current.portfolio || {}), ...plan.data.portfolio },
          financialRequests: { ...(current.financialRequests || {}), ...plan.data.financialRequests },
        }
      })
      if (!result.committed || !result.snapshot.exists()) throw new BackupError('Data berubah atau akun tidak tersedia; ulangi preview. Tidak ada data ditimpa.', 409)
      return NextResponse.json({ success: true, data: { restored } }, { headers: privateHeaders })
    } finally { await release().catch(() => {}) }
  } catch (error) { return failure(error) }
}
