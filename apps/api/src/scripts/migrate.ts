import { runMigrations } from '@floorline/db'

const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is required')
  process.exit(1)
}
await runMigrations(url)
console.log('migrations applied')
