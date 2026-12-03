import type { Metadata, Viewport } from 'next'
import { Syne, Space_Grotesk, JetBrains_Mono } from 'next/font/google'
import './globals.css'
import { Providers } from './providers'
import { AppToaster } from '@/components/shared/AppToaster'
import { themeScript } from '@/lib/theme'

const syne         = Syne({ subsets: ['latin'], variable: '--font-syne', display: 'swap' })
const spaceGrotesk = Space_Grotesk({ subsets: ['latin'], variable: '--font-space', display: 'swap' })
const jetbrainsMono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains', display: 'swap' })

export const metadata: Metadata = {
  title:       { default: 'Finuvo', template: '%s | Finuvo' },
  description: 'Kelola keuangan & portofolio investasi Anda',
  manifest:    '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Finuvo' },
  other: {
    'mobile-web-app-capable': 'yes',
  },
  icons: {
    icon:  [
      { url: '/favicon.ico',            sizes: 'any' },
      { url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
  openGraph: {
    title:       'Finuvo',
    description: 'Kelola keuangan & portofolio investasi Anda',
    type:        'website',
  },
}

export const viewport: Viewport = {
  themeColor:     '#061510',
  width:          'device-width',
  initialScale:   1,
  maximumScale:   1,
  userScalable:   false,
  viewportFit:    'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className={`${syne.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
        <Providers>
          {children}
          <AppToaster />
        </Providers>
      </body>
    </html>
  )
}
