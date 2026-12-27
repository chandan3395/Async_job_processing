import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getPool } from './pool.js';
import { databaseErrorCode } from './errors.js';

const migrationDirectory = fileURLToPath(new URL('./migrations/', import.meta.url));

export async function runMigrations({ database = getPool(), directory = migrationDirectory } = {}) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const migrations = [];
  for (const name of names) {
    if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(name)) {
      throw new Error('Migration filenames must use YYYYMMDDHHmmss_lowercase_name.sql');
    }
    const sql = await readFile(path.join(directory, name), 'utf8');
    migrations.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }

  const client = await database.connect();
  let transactionOpen = false;
  let discardClient = false;
  let currentMigration;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    // Serialize runners before creating or reading the tracking table.
    // Transaction-level locks release automatically on commit/disconnect.
    await client.query('SELECT pg_advisory_xact_lock(714230, 1)');
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const { rows } = await client.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));
    const available = new Map(migrations.map((migration) => [migration.name, migration.checksum]));
    for (const row of rows) {
      if (available.get(row.name) !== row.checksum) {
        throw new Error('Previously applied migration is missing or changed; restore the original files.');
      }
    }
    const pending = migrations.filter((migration) => !applied.has(migration.name));
    for (const migration of pending) {
      currentMigration = migration.name;
      await client.query(migration.sql);
      await client.query('INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)',
        [migration.name, migration.checksum]);
    }
    await client.query('COMMIT');
    transactionOpen = false;
    return { applied: pending.map((migration) => migration.name), alreadyApplied: rows.length };
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
    }
    const integrityError = error.message === 'Previously applied migration is missing or changed; restore the original files.';
    throw new Error(integrityError ? error.message
      : `Migration run failed${currentMigration ? ` at ${currentMigration}` : ''} (${databaseErrorCode(error)}). Check migration tracking before retrying.`);
  } finally {
    client.release(discardClient);
  }
}
