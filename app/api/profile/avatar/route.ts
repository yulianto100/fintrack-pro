import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase, getAdminStorageBucket } from '@/lib/firebase-admin'

export const runtime = 'nodejs'

const MAX_AVATAR_SIZE = 5 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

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
    case 'image/gif':
      return 'gif'
    default:
      return 'jpg'
  }
}

function createAvatarImageUrl(version: number) {
  return `/api/profile/avatar?v=${version}`
}

// Verify actual file bytes — the client-supplied MIME type alone is spoofable
// (an HTML/SVG payload labeled image/png would otherwise be stored & served).
function detectImageType(buffer: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | null {
  if (buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg'
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return 'image/png'
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (buffer.length >= 6 && buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
  return null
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

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const formData = await request.formData()
    const upload = formData.get('avatar')

    if (!isUploadFile(upload)) {
      return NextResponse.json({ success: false, error: 'Foto profil tidak valid' }, { status: 400 })
    }

    if (!ALLOWED_IMAGE_TYPES.has(upload.type)) {
      return NextResponse.json({ success: false, error: 'Format foto harus JPG, PNG, WEBP, atau GIF' }, { status: 400 })
    }

    if (upload.size > MAX_AVATAR_SIZE) {
      return NextResponse.json({ success: false, error: 'Ukuran foto maksimal 5MB' }, { status: 400 })
    }

    const db = getAdminDatabase()
    const profileRef = db.ref(`users/${userId}/profile`)
    const profileSnap = await profileRef.get()
    const profile = profileSnap.exists() ? profileSnap.val() : {}
    const previousAvatarPath = typeof profile?.avatarPath === 'string' ? profile.avatarPath : null

    const buffer = Buffer.from(await upload.arrayBuffer())
    const detectedType = detectImageType(buffer)
    if (!detectedType) {
      return NextResponse.json({ success: false, error: 'File bukan gambar yang valid' }, { status: 400 })
    }

    const extension = getExtension(detectedType)
    const avatarPath = `users/${userId}/profile/avatar-${randomUUID()}.${extension}`
    const downloadToken = randomUUID()

    try {
      const bucket = getAdminStorageBucket()
      const file = bucket.file(avatarPath)

      await file.save(buffer, {
        resumable: false,
        metadata: {
          contentType: upload.type,
          cacheControl: 'public, max-age=31536000',
          metadata: {
            firebaseStorageDownloadTokens: downloadToken,
          },
        },
      })

      const image = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(avatarPath)}?alt=media&token=${downloadToken}`

      await profileRef.update({
        image,
        avatarPath,
        avatarData: null,
        avatarContentType: null,
        avatarStorage: 'firebase',
        updatedAt: new Date().toISOString(),
      })

      if (
        previousAvatarPath &&
        previousAvatarPath !== avatarPath &&
        previousAvatarPath.startsWith(`users/${userId}/profile/`)
      ) {
        bucket.file(previousAvatarPath).delete({ ignoreNotFound: true }).catch((error) => {
          console.warn('[POST /api/profile/avatar] failed to delete old avatar', error)
        })
      }

      return NextResponse.json({ success: true, data: { image } })
    } catch (storageError) {
      console.warn('[POST /api/profile/avatar] storage unavailable, saving avatar in database', storageError)
    }

    const version = Date.now()
    const image = createAvatarImageUrl(version)

    await profileRef.update({
      image,
      avatarData: buffer.toString('base64'),
      avatarContentType: upload.type,
      avatarPath: null,
      avatarStorage: 'database',
      avatarUpdatedAt: version,
      updatedAt: new Date().toISOString(),
    })

    return NextResponse.json({ success: true, data: { image } })
  } catch (err) {
    console.error('[POST /api/profile/avatar]', err)
    return NextResponse.json({ success: false, error: 'Gagal menyimpan foto profil' }, { status: 500 })
  }
}

export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db = getAdminDatabase()
    const profileSnap = await db.ref(`users/${userId}/profile`).get()
    const profile = profileSnap.exists() ? profileSnap.val() : {}
    const avatarData = typeof profile?.avatarData === 'string' ? profile.avatarData : null
    const avatarContentType = typeof profile?.avatarContentType === 'string' ? profile.avatarContentType : 'image/jpeg'

    if (!avatarData) {
      return NextResponse.json({ success: false, error: 'Foto profil tidak ditemukan' }, { status: 404 })
    }

    return new NextResponse(Buffer.from(avatarData, 'base64'), {
      headers: {
        'Content-Type': avatarContentType,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (err) {
    console.error('[GET /api/profile/avatar]', err)
    return NextResponse.json({ success: false, error: 'Gagal membuka foto profil' }, { status: 500 })
  }
}
