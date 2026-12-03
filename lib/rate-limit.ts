import { createHash } from 'node:crypto'
import { getAdminDatabase } from './firebase-admin'

export async function consumeRateLimit(scope: string, key: string, limit = 10, windowMs = 900_000): Promise<boolean> {
  const hash = createHash('sha256').update(`${scope}\0${key}`).digest('hex')
  const now = Date.now()
  const result = await getAdminDatabase().ref(`rateLimits/${hash}`).transaction((current) => {
    const state = current && Number(current.resetAt) > now ? current : { count: 0, resetAt: now + windowMs }
    if (Number(state.count) >= limit) return undefined
    return { count: Number(state.count) + 1, resetAt: state.resetAt }
  })
  return result.committed
}

export function requestIp(headers: Headers | Record<string, string | string[] | undefined>): string {
  const value = headers instanceof Headers ? headers.get('x-forwarded-for') : headers['x-forwarded-for']
  return (Array.isArray(value) ? value[0] : value || 'unknown').split(',')[0].trim().slice(0, 128)
}
