import './phone.css'
import { FloorlineApp } from './app'
import { EvenDevice } from './device'
import { PhoneView } from './phone'

const apiUrl =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:4100'
const webUrl =
  (import.meta.env.VITE_WEB_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:3100'
const pairUrlLabel = `${webUrl.replace(/^https?:\/\//, '')}/pair`

const phone = new PhoneView(document.getElementById('phone')!)
const device = new EvenDevice()

if (await device.connect()) {
  console.log('FLOORLINE_BRIDGE_READY')
  const app = new FloorlineApp(device, phone, { apiUrl, pairUrlLabel })
  await app.start()
} else {
  phone.fatal(
    'Open Floorline from the Even Realities app (or the Even Hub simulator). A regular browser cannot reach the glasses.',
  )
}
