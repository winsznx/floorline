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
