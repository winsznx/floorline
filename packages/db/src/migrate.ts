import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createDatabase } from './client'

export async function runMigrations(url: string): Promise<void> {
  const handle = createDatabase(url, { max: 1, applicationName: 'floorline-migrate' })
  try {
    const folder =
      process.env.MIGRATIONS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle')
    await migrate(handle.db, { migrationsFolder: folder })
  } finally {
    await handle.close()
  }
}

const isEntry = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
if (isEntry) {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
  if (!url) {
    console.error('DATABASE_URL is required')
    process.exit(1)
  }
  runMigrations(url)
    .then(() => console.log('migrations applied'))
    .catch((error: unknown) => {
      console.error(error)
      process.exit(1)
    })
}
