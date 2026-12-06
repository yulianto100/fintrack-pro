import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { consumeRateLimit } from '@/lib/rate-limit'
import { BackupError, createDownloadBackup } from '@/lib/financial-backup'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const CHUNK_BYTES = 1024 * 1024
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' }

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    if (!userId || userId === 'undefined' || userId === 'null')
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers })
    const query = new URL(request.url).searchParams
    const chunk = query.get('chunk')
    const revision = query.get('revision')
    const requestedAt = query.get('createdAt')
    if (chunk !== null && (!/^[0-9]+$/.test(chunk) || !revision || !/^[a-f0-9]{64}$/.test(revision) ||
        !requestedAt || !Number.isFinite(Date.parse(requestedAt)) || new Date(requestedAt).toISOString() !== requestedAt ||
        Math.abs(Date.now() - Date.parse(requestedAt)) > 15 * 60_000))
      return NextResponse.json({ success: false, error: 'Parameter bagian backup tidak valid; mulai ulang unduhan' }, { status: 400, headers })
    if (!await consumeRateLimit('backup-download', userId, 120, 60_000))
      return NextResponse.json({ success: false, error: 'Terlalu banyak permintaan backup' }, { status: 429, headers })
    const createdAt = chunk === null ? new Date().toISOString() : requestedAt!
    const snapshot = await getAdminDatabase().ref(`users/${userId}`).get()
    const bytes = createDownloadBackup(snapshot.val(), userId, process.env.NEXTAUTH_SECRET || '', createdAt)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const chunks = Math.ceil(bytes.length / CHUNK_BYTES)
    if (chunk === null) return NextResponse.json({ bytes: bytes.length, chunks, revision: hash, sha256: hash, createdAt }, { headers })
    if (hash !== revision) return NextResponse.json({ success: false, error: 'Data berubah; mulai ulang unduhan agar arsip konsisten' }, { status: 409, headers })
    const index = Number(chunk)
    if (!Number.isSafeInteger(index) || index >= chunks)
      return NextResponse.json({ success: false, error: 'Bagian backup tidak valid' }, { status: 400, headers })
    return NextResponse.json({ data: bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES).toString('base64') }, { headers })
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof BackupError ? error.message : 'Unduhan backup gagal' },
      { status: error instanceof BackupError ? error.status : 500, headers })
  }
}
