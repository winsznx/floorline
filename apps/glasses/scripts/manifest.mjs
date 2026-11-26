import { mkdirSync, writeFileSync } from 'node:fs'

/** Writes build/app.json with the network whitelist pointing at the configured API origin. */
const api = process.env.VITE_API_URL
if (!api) {
  console.error('VITE_API_URL is required to build the package manifest')
  process.exit(1)
}
const origin = new URL(api).origin
const manifest = {
  package_id: 'com.floorline.glasses',
  edition: '202601',
  name: 'Floorline',
  version: process.env.FLOORLINE_VERSION ?? '1.0.0',
  min_sdk_version: '0.0.16',
  entrypoint: 'index.html',
  permissions: [
    {
      name: 'network',
      desc: 'Loads your assignments from the Floorline server and sends the confirmations you choose.',
      whitelist: [origin],
    },
    {
      name: 'g2-microphone',
      desc: 'Records a short spoken update only after you tap Start recording. Audio is deleted after transcription.',
    },
  ],
  supported_languages: ['en'],
}
mkdirSync('build', { recursive: true })
writeFileSync('build/app.json', `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`manifest written for ${origin}`)
