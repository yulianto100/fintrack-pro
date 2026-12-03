import { randomUUID } from 'node:crypto'
import { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import CredentialsProvider from 'next-auth/providers/credentials'
import { getAdminDatabase } from './firebase-admin'
import { lookupEmailUid } from './email-index'
import bcrypt from 'bcryptjs'
import { consumeRateLimit, requestIp } from './rate-limit'

// ─── User setup ───────────────────────────────────────────────────────────────
export async function ensureUserSetup(uid: string, data: {
  email?: string | null; name?: string | null; image?: string | null
}) {
  try {
    const db   = getAdminDatabase()
    const ref  = db.ref(`users/${uid}/profile`)
    const snap = await ref.get()
    if (!snap.exists()) {
      // Concurrent initializers can both read "missing". Only the transaction
      // winner may create the profile and defaults; a stale loser must not
      // reset a profile the user already completed.
      const setupToken = randomUUID()
      const created = await ref.transaction(current => current === null ? {
        id: uid,
        email:           data.email  ?? '',
        name:            data.name   ?? '',
        image:           data.image  ?? '',
        provider:        'google',
        profileCompleted: false,   // set true after username+password created
        createdAt:       new Date().toISOString(),
        setupToken,
      } : current)
      if (created.snapshot.child('setupToken').val() === setupToken) {
        await createDefaultCategories(uid)
        await ref.update({ setupToken: null })
      }
    } else {
      const upd: Record<string, string> = { lastLogin: new Date().toISOString() }
      const profile = snap.val() as { image?: string; avatarPath?: string } | null
      if (data.name)  upd.name  = data.name
      if (data.image && !profile?.image && !profile?.avatarPath) upd.image = data.image
      await ref.update(upd)
    }
  } catch (err) {
    console.error('[ensureUserSetup]', err)
  }
}

async function createDefaultCategories(uid: string) {
  const db  = getAdminDatabase()
  const ref = db.ref(`users/${uid}/categories`)
  const defaults = [
    { name: 'Gaji',          icon: '💼', type: 'income',  color: '#34d36e' },
    { name: 'Freelance',     icon: '💻', type: 'income',  color: '#63b3ed' },
    { name: 'Investasi',     icon: '📈', type: 'income',  color: '#d6aaff' },
    { name: 'Bonus',         icon: '🎁', type: 'income',  color: '#f6cc60' },
    { name: 'Lainnya',       icon: '💰', type: 'income',  color: '#68d391' },
    { name: 'Makan & Minum', icon: '🍜', type: 'expense', color: '#fc8181' },
    { name: 'Transport',     icon: '🚗', type: 'expense', color: '#f6ad55' },
    { name: 'Belanja',       icon: '🛍️', type: 'expense', color: '#f687b3' },
    { name: 'Tagihan',       icon: '📱', type: 'expense', color: '#b794f4' },
    { name: 'Kesehatan',     icon: '🏥', type: 'expense', color: '#4fd1c5' },
    { name: 'Hiburan',       icon: '🎬', type: 'expense', color: '#fbd38d' },
    { name: 'Pendidikan',    icon: '📚', type: 'expense', color: '#63b3ed' },
    { name: 'Tabungan',      icon: '🏦', type: 'expense', color: '#34d36e' },
    { name: 'Lainnya',       icon: '📋', type: 'expense', color: '#718096' },
  ]
  const batch: Record<string, object> = {}
  defaults.forEach((cat) => {
    const key = ref.push().key!
    batch[key] = { ...cat, id: key, userId: uid, createdAt: new Date().toISOString() }
  })
  // Merge, never replace: a user (or a concurrent initializer) may already
  // have added custom categories before this writes.
  await ref.transaction(current => ({ ...(current && typeof current === 'object' ? current : {}), ...batch }))
}

// ─── NextAuth ─────────────────────────────────────────────────────────────────
export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId:     process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),

    CredentialsProvider({
      id: 'credentials',
      name: 'Email & Password',
      credentials: {
        identifier: { label: 'Email atau Username', type: 'text'     },
        password:   { label: 'Password',            type: 'password' },
      },
      async authorize(creds, req) {
        if (typeof creds?.identifier !== 'string' || typeof creds?.password !== 'string' || !creds.identifier || !creds.password || creds.identifier.length > 254) return null
        const identifier = creds.identifier.trim()
        const isEmail = identifier.includes('@')
        if (!isEmail && !/^[a-zA-Z0-9_]{3,20}$/.test(identifier)) throw new Error('Email/username atau password salah')
        const identity = identifier.toLowerCase()
        const ip = requestIp(req?.headers || {})
        if (!await consumeRateLimit('login-ip', ip, 50) || !await consumeRateLimit('login-account', identity, 10))
          throw new Error('Terlalu banyak percobaan login. Coba lagi dalam 15 menit.')

        const db = getAdminDatabase()

        let uid: string | null = null

        if (isEmail) {
          // Lookup via emailIndex — collision-free hash key first, legacy key as fallback
          uid = await lookupEmailUid(db, identifier)
        } else {
          // Lookup via usernameIndex
          const snap = await db.ref(`usernameIndex/${identifier}`).get()
          if (snap.exists()) uid = snap.val() as string
        }

        // Every credential failure returns the SAME message — distinct errors
        // (unknown user / no password / wrong password) let an attacker
        // enumerate accounts and their login method.
        const invalid = 'Email/username atau password salah'
        if (!uid) throw new Error(invalid)

        const authSnap = await db.ref(`users/${uid}/auth`).get()
        if (!authSnap.exists()) throw new Error(invalid)

        const auth = authSnap.val() as { passwordHash?: string; username?: string; email?: string; sessionVersion?: number }
        if (!auth.passwordHash) throw new Error(invalid)

        const valid = await bcrypt.compare(creds.password, auth.passwordHash)
        if (!valid) throw new Error(invalid)

        const profileSnap = await db.ref(`users/${uid}/profile`).get()
        const profile     = profileSnap.exists() ? profileSnap.val() : {}

        return {
          id:    uid,
          sessionVersion: Number(auth.sessionVersion || 0),
          email: auth.email || identifier,
          name:  auth.username || profile.name || identifier,
          image: profile.image || null,
        }
      },
    }),
  ],

  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },

  callbacks: {
    async jwt({ token, user, account, trigger }) {
      if (user?.id) token.uid = user.id
      if (user?.image) token.picture = user.image
      if (account?.provider === 'google' && account.providerAccountId) {
        token.uid      = account.providerAccountId
        token.provider = 'google'
        // Check if profile completed (done async — read from DB)
        // Use a lightweight flag stored on the token
        if (account.type === 'oauth') {
          try {
            const { getAdminDatabase } = await import('./firebase-admin')
            const db       = getAdminDatabase()
            const profSnap = await db.ref(`users/${account.providerAccountId}/profile`).get()
            const profile = profSnap.exists() ? profSnap.val() as { profileCompleted?: boolean; name?: string; email?: string; image?: string } : {}
            token.profileCompleted = profile.profileCompleted ?? false
            if (profile.name) token.name = profile.name
            if (profile.email) token.email = profile.email
            if (profile.image) token.picture = profile.image
          } catch {
            token.profileCompleted = false
          }
        }
      }
      // A client-triggered update may request a refresh, but DB remains authoritative.
      if (trigger === 'update') {
        const uid = (token.uid as string | undefined) || token.sub
        if (!uid) {
          token.profileCompleted = false
        } else {
          try {
            const db = getAdminDatabase()
            const profileSnap = await db.ref(`users/${uid}/profile`).get()
            const profile = profileSnap.exists()
              ? profileSnap.val() as { profileCompleted?: boolean; name?: string; image?: string }
              : {}
            token.profileCompleted = profile.profileCompleted === true
            if (typeof profile.name === 'string') token.name = profile.name
            if (typeof profile.image === 'string') token.picture = profile.image
          } catch {
            token.profileCompleted = false
          }
        }
      }
      const sessionUid = (token.uid as string | undefined) || token.sub
      if (sessionUid) {
        const versionSnap = await getAdminDatabase().ref(`users/${sessionUid}/auth/sessionVersion`).get()
        const version = Number(versionSnap.val() || 0)
        if (user?.id) token.sessionVersion = account?.provider === 'credentials' ? Number(user.sessionVersion || 0) : version
        if (Number(token.sessionVersion || 0) !== version) throw new Error('Sesi berakhir, silakan login ulang')
      }
      return token
    },
    async session({ session, token }) {
      session.user.id               = (token.uid as string) || token.sub || ''
      session.user.profileCompleted = token.profileCompleted as boolean | undefined
      session.user.provider         = token.provider as string | undefined
      session.user.image            = (token.picture as string | null | undefined) ?? session.user.image
      return session
    },
    async signIn({ user, account }) {
      if (account?.provider === 'google') {
        const uid = account.providerAccountId
        user.id   = uid
        await ensureUserSetup(uid, { email: user.email, name: user.name, image: user.image })

        // Check if this Google user already has credentials set
        // We store this info in profile.profileCompleted
        // The redirect to /complete-profile is handled by middleware/dashboard
      }
      return true
    },
  },

  pages:  { signIn: '/login', error: '/login' },
  secret: process.env.NEXTAUTH_SECRET,
}
