import Script from 'next/script'
import { MiniApp } from './mini-app'

export const metadata = { title: 'Floorline in Telegram' }

export default function TelegramMiniAppPage() {
  return (
    <>
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
      <MiniApp />
    </>
  )
}
