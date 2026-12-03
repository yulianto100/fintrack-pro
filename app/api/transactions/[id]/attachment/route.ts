import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase, getAdminStorageBucket } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'

export const runtime = 'nodejs'

const MAX_SIZE = 6 * 1024 * 1024
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
class AttachmentConflict extends Error {}
async function updateAttachment(ref: ReturnType<ReturnType<typeof getAdminDatabase>['ref']>, fields: Record<string, unknown>) {
  const result = await ref.transaction(current => current === null ? current : { ...current, ...fields })
  if (!result.committed || !result.snapshot.exists()) throw new AttachmentConflict('Transaksi berubah atau dihapus')
}

/**
 * Sniff magic bytes — the client MIME type is attacker-controlled, so a file
 * labelled image/png could actually be HTML/script and get served back to the
 * user's browser. Returns the DETECTED mime, or null when it is not one of the
 * allowed formats.
 */
function detectMime(buffer: Buffer): string | null {
  if (buffer.length < 12) return null
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png'
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) return 'image/webp'
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) return 'application/pdf'
  return null
}

interface StoredAttachmentFields {
  attachmentUrl?: string | null
  attachmentPath?: string | null
  attachmentType?: 'image' | 'pdf' | null
  attachmentSize?: number | null
  attachmentData?: string | null
  attachmentContentType?: string | null
  attachmentStorage?: 'firebase' | 'database' | null
  attachmentUpdatedAt?: number | null
}

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch {
    return null
  }
}

function isUploadFile(value: FormDataEntryValue | null): value is File {
  return (
    typeof value === 'object' &&
    value !== null &&
    'arrayBuffer' in value &&
    'type' in value &&
    'size' in value
  )
}

function getExtension(contentType: string) {
  switch (contentType) {
    case 'image/png':
      return 'png'
    case 'image/webp':
      return 'webp'
    case 'application/pdf':
      return 'pdf'
    default:
      return 'jpg'
  }
}

function getAttachmentType(contentType: string): 'image' | 'pdf' {
  return contentType === 'application/pdf' ? 'pdf' : 'image'
}

function createDatabaseAttachmentUrl(txId: string, version: number) {
  return `/api/transactions/${txId}/attachment?v=${version}`
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const txId = (await params).id
  if (!isDatabaseKey(txId)) return NextResponse.json({ success: false, error: 'ID transaksi tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const txRef = db.ref(`users/${userId}/transactions/${txId}`)
    const txSnap = await txRef.get()
    if (!txSnap.exists()) {
      return NextResponse.json({ success: false, error: 'Transaksi tidak ditemukan' }, { status: 404 })
    }

    const formData = await request.formData()
    const upload = formData.get('file')
    if (!isUploadFile(upload)) {
      return NextResponse.json({ success: false, error: 'File tidak valid' }, { status: 400 })
    }
    if (!ALLOWED.has(upload.type)) {
      return NextResponse.json({ success: false, error: 'Format harus JPG/PNG/WEBP/PDF' }, { status: 400 })
    }
    if (upload.size > MAX_SIZE) {
      return NextResponse.json({ success: false, error: 'Ukuran maksimal 6 MB' }, { status: 400 })
    }

    const buffer = Buffer.from(await upload.arrayBuffer())
    // Verify actual content — never trust the client MIME. The detected type
    // is what gets stored and served back.
    const detectedMime = detectMime(buffer)
    if (!detectedMime) {
      return NextResponse.json({ success: false, error: 'File bukan gambar/PDF yang valid' }, { status: 400 })
    }

    const tx = txSnap.val() as StoredAttachmentFields
    const previousPath = tx.attachmentPath || null
    const ext = getExtension(detectedMime)
    const path = `users/${userId}/transactions/${txId}/receipt-${Date.now()}.${ext}`
    const downloadToken = randomUUID()
    const attachmentType = getAttachmentType(detectedMime)

    try {
      const bucket = getAdminStorageBucket()
      const file = bucket.file(path)

      await file.save(buffer, {
        resumable: false,
        metadata: {
          contentType: detectedMime,
          cacheControl: 'public, max-age=31536000',
          metadata: {
            firebaseStorageDownloadTokens: downloadToken,
          },
        },
      })

      const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${downloadToken}`

      await updateAttachment(txRef, {
        attachmentUrl: url,
        attachmentPath: path,
        attachmentType,
        attachmentSize: upload.size,
        attachmentData: null,
        attachmentContentType: null,
        attachmentStorage: 'firebase',
        attachmentUpdatedAt: null,
        updatedAt: new Date().toISOString(),
      })

      if (
        previousPath &&
        previousPath !== path &&
        previousPath.startsWith(`users/${userId}/transactions/${txId}/`)
      ) {
        bucket.file(previousPath).delete({ ignoreNotFound: true }).catch((error) => {
          console.warn('[POST attachment] gagal menghapus struk lama', error)
        })
      }

      return NextResponse.json({ success: true, data: { url, path, type: attachmentType, size: upload.size } })
    } catch (storageError) {
      if (storageError instanceof AttachmentConflict) {
        try { await getAdminStorageBucket().file(path).delete({ ignoreNotFound: true }) } catch { /* best-effort orphan cleanup */ }
        throw storageError
      }
      console.warn('[POST attachment] storage tidak tersedia, menyimpan struk di database', storageError)
    }

    const version = Date.now()
    const url = createDatabaseAttachmentUrl(txId, version)

    await updateAttachment(txRef, {
      attachmentUrl: url,
      attachmentPath: null,
      attachmentType,
      attachmentSize: upload.size,
      attachmentData: buffer.toString('base64'),
      attachmentContentType: detectedMime,
      attachmentStorage: 'database',
      attachmentUpdatedAt: version,
      updatedAt: new Date().toISOString(),
    })

    if (previousPath && previousPath.startsWith(`users/${userId}/transactions/${txId}/`)) {
      try {
        const bucket = getAdminStorageBucket()
        await bucket.file(previousPath).delete({ ignoreNotFound: true })
      } catch {
        // Non-fatal when storage is unavailable.
      }
    }

    return NextResponse.json({ success: true, data: { url, path: null, type: attachmentType, size: upload.size } })
  } catch (err) {
    if (err instanceof AttachmentConflict) return NextResponse.json({ success: false, error: err.message }, { status: 409 })
    console.error('[POST /api/transactions/[id]/attachment]', err)
    return NextResponse.json({ success: false, error: 'Gagal upload struk' }, { status: 500 })
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID transaksi tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const txSnap = await db.ref(`users/${userId}/transactions/${(await params).id}`).get()
    if (!txSnap.exists()) {
      return NextResponse.json({ success: false, error: 'Transaksi tidak ditemukan' }, { status: 404 })
    }

    const tx = txSnap.val() as StoredAttachmentFields
    const attachmentData = typeof tx.attachmentData === 'string' ? tx.attachmentData : null
    const contentType = typeof tx.attachmentContentType === 'string' ? tx.attachmentContentType : 'image/jpeg'

    if (!attachmentData) {
      return NextResponse.json({ success: false, error: 'Struk tidak ditemukan' }, { status: 404 })
    }

    // nosniff: without it a mislabeled payload could be sniffed as HTML and
    // executed in the app origin (stored XSS).
    const safeType = ALLOWED.has(contentType) ? contentType : 'application/octet-stream'
    return new NextResponse(new Uint8Array(Buffer.from(attachmentData, 'base64')), {
      headers: {
        'Content-Type': safeType,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store, max-age=0',
      },
    })
  } catch (err) {
    console.error('[GET attachment]', err)
    return NextResponse.json({ success: false, error: 'Gagal membuka struk' }, { status: 500 })
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID transaksi tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const txRef = db.ref(`users/${userId}/transactions/${(await params).id}`)
    const txSnap = await txRef.get()
    if (!txSnap.exists()) {
      return NextResponse.json({ success: false, error: 'Transaksi tidak ditemukan' }, { status: 404 })
    }

    const tx = txSnap.val() as StoredAttachmentFields
    if (tx.attachmentPath && tx.attachmentPath.startsWith(`users/${userId}/transactions/${(await params).id}/`)) {
      try {
        const bucket = getAdminStorageBucket()
        await bucket.file(tx.attachmentPath).delete({ ignoreNotFound: true })
      } catch (e) {
        console.warn('[DELETE attachment] storage error', e)
      }
    }

    await updateAttachment(txRef, {
      attachmentUrl: null,
      attachmentPath: null,
      attachmentType: null,
      attachmentSize: null,
      attachmentData: null,
      attachmentContentType: null,
      attachmentStorage: null,
      attachmentUpdatedAt: null,
      updatedAt: new Date().toISOString(),
    })

    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof AttachmentConflict) return NextResponse.json({ success: false, error: err.message }, { status: 409 })
    console.error('[DELETE attachment]', err)
    return NextResponse.json({ success: false, error: 'Gagal hapus struk' }, { status: 500 })
  }
}
