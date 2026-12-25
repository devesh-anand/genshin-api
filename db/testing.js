/** Test helper: a migrated, throwaway in-memory database behind getDb(). */
import { migrate } from 'drizzle-orm/pglite/migrator';
import { openDatabase, setDatabase, closeDb } from '../lib/db.js';
import { MIGRATIONS_DIR } from './migrations.js';

/** Call in before(); returns the after() cleanup. */
export async function useTestDatabase() {
   const handle = await openDatabase('pglite://memory');
   await migrate(handle.db, { migrationsFolder: MIGRATIONS_DIR });
   setDatabase(handle);
   return closeDb;
}
