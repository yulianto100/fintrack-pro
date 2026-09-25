import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const subscription = await request.json()
    if (typeof subscription?.endpoint !== 'string' || !subscription.endpoint.startsWith('https://'))
      return NextResponse.json({ error: 'Invalid subscription' }, { status: 400 })
    // Whitelist — a raw spread lets a client drop arbitrary keys (or giant
    // strings) into the subscription node.
    const keys = subscription.keys && typeof subscription.keys === 'object' ? subscription.keys : {}
    const record = {
      endpoint: subscription.endpoint.slice(0, 2000),
      ...(typeof keys.p256dh === 'string' && { keys: { p256dh: keys.p256dh.slice(0, 500) } }),
      ...(typeof keys.auth === 'string' && { keys: { ...(typeof keys.p256dh === 'string' ? { p256dh: keys.p256dh.slice(0, 500) } : {}), auth: keys.auth.slice(0, 200) } }),
      ...(subscription.expirationTime !== undefined && { expirationTime: subscription.expirationTime }),
      createdAt: new Date().toISOString(),
    }
    const key = Buffer.from(subscription.endpoint).toString('base64').slice(0, 50)
    await getAdminDatabase().ref(`users/${userId}/pushSubscriptions/${key}`).set(record)
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { endpoint } = await request.json()
    if (!endpoint) return NextResponse.json({ error: 'endpoint required' }, { status: 400 })
    const key = Buffer.from(endpoint).toString('base64').slice(0, 50)
    await getAdminDatabase().ref(`users/${userId}/pushSubscriptions/${key}`).remove()
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
