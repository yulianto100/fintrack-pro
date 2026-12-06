export async function downloadFinancialBackup(): Promise<Blob> {
  const read = async (url: string) => {
    const response = await fetch(url, { cache: 'no-store' })
    const json = await response.json()
    if (!response.ok) throw new Error(json.error || 'Unduhan backup gagal')
    return json
  }
  const manifest = await read('/api/backup/download')
  if (!Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0 || manifest.bytes > 32 * 1024 * 1024 ||
      !Number.isSafeInteger(manifest.chunks) || manifest.chunks < 1 || manifest.chunks > 32 ||
      typeof manifest.createdAt !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256) || manifest.revision !== manifest.sha256)
    throw new Error('Manifest backup tidak valid')
  const pieces: Uint8Array[] = []
  let size = 0
  for (let index = 0; index < manifest.chunks; index++) {
    const query = new URLSearchParams({ revision: manifest.revision, createdAt: manifest.createdAt, chunk: String(index) })
    const part = await read(`/api/backup/download?${query}`)
    if (typeof part.data !== 'string' || part.data.length > 1400000) throw new Error('Bagian backup tidak valid')
    const binary = atob(part.data)
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    size += bytes.length
    if (bytes.length > 1024 * 1024 || size > manifest.bytes) throw new Error('Ukuran backup tidak valid')
    pieces.push(bytes)
  }
  if (size !== manifest.bytes) throw new Error('Backup tidak lengkap')
  const all = new Uint8Array(size)
  let offset = 0
  for (const piece of pieces) { all.set(piece, offset); offset += piece.length }
  const digest = await crypto.subtle.digest('SHA-256', all)
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (hash !== manifest.sha256) throw new Error('Pemeriksaan integritas backup gagal')
  return new Blob([all], { type: 'application/json' })
}
