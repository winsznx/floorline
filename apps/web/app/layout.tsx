import type { Metadata, Viewport } from 'next'
import { Archivo, Public_Sans } from 'next/font/google'
import './globals.css'

const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo', display: 'swap' })
const publicSans = Public_Sans({ subsets: ['latin'], variable: '--font-public-sans', display: 'swap' })

const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: { default: 'Floorline: confirm changing event instructions on Even G2', template: '%s | Floorline' },
  description:
    'Coordinators send assignments in Telegram. Staff accept the exact version on Even G2 and reconfirm when details change, without taking out a phone.',
  openGraph: {
    title: 'Floorline',
    description: 'Confirm changing event instructions without taking out your phone.',
    images: ['/og.png'],
  },
  icons: { icon: '/icon.svg' },
}

export const viewport: Viewport = { themeColor: '#f4f5f1', width: 'device-width', initialScale: 1 }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${publicSans.variable}`}>
      <body>{children}</body>
    </html>
  )
}
