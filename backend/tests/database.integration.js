import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { databaseConfig } from '../src/database/config.js';
import { getPool, query, closePool } from '../src/database/pool.js';
import { checkDatabase } from '../src/database/health.js';
import { runMigrations } from '../src/database/migrate.js';

const databaseName = `migration_test_${randomUUID().replaceAll('-', '')}`;
let database;
let directory;
let created = false;

beforeAll(async () => {
  // Only a disposable database is modified; the configured database is the admin connection.
  await query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  database = new pg.Pool({ ...databaseConfig(), database: databaseName });
  directory = await mkdtemp(path.join(tmpdir(), 'async-job-migrations-'));
}, 15000);

afterAll(async () => {
  try {
    if (database) await database.end();
    if (created) await query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await closePool();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test('shared pool connects, executes a parameterized query and checks connectivity', async () => {
  expect(getPool()).toBe(getPool());
  expect((await query('SELECT $1::integer AS value', [42])).rows).toEqual([{ value: 42 }]);
  await expect(checkDatabase()).resolves.toEqual({ status: 'ok' });
});

test('empty migration runs are repeatable and create only the metadata table', async () => {
  await expect(runMigrations({ database, directory })).resolves.toEqual({ applied: [], alreadyApplied: 0 });
  await expect(runMigrations({ database, directory })).resolves.toEqual({ applied: [], alreadyApplied: 0 });
  const { rows } = await database.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  expect(rows).toEqual([{ tablename: 'schema_migrations' }]);
});

test('concurrent runners apply once, detect edits, and atomically recover from failure', async () => {
  const name = '20261207000001_tracking_probe.sql';
  const sql = 'SELECT pg_sleep(0.1); SELECT 1;';
  await writeFile(path.join(directory, name), sql);
  const results = await Promise.all([
    runMigrations({ database, directory }),
    runMigrations({ database, directory }),
  ]);
  expect(results.map((result) => result.applied.length).sort()).toEqual([0, 1]);
  const { rows } = await database.query('SELECT name, checksum, applied_at FROM public.schema_migrations');
  expect(rows).toHaveLength(1);
  expect(rows[0].name).toBe(name);
  expect(rows[0].checksum).toMatch(/^[a-f0-9]{64}$/);
  expect(rows[0].applied_at).toBeInstanceOf(Date);

  await writeFile(path.join(directory, name), 'SELECT 2;');
  await expect(runMigrations({ database, directory })).rejects.toThrow('missing or changed');
  await writeFile(path.join(directory, name), sql);

  const nextName = '20261207000002_pending_probe.sql';
  const failureName = '20261207000003_failure_probe.sql';
  await writeFile(path.join(directory, nextName), 'SELECT 2;');
  await writeFile(path.join(directory, failureName), 'SELECT secret_value FROM nonexistent_probe_table;');
  await expect(runMigrations({ database, directory })).rejects.toThrow(`at ${failureName} (42P01)`);
  expect((await database.query('SELECT name FROM public.schema_migrations')).rows).toEqual([{ name }]);
  await writeFile(path.join(directory, failureName), 'SELECT 3;');
  await expect(runMigrations({ database, directory })).resolves.toEqual({ applied: [nextName, failureName], alreadyApplied: 1 });
  await expect(runMigrations({ database, directory })).resolves.toEqual({ applied: [], alreadyApplied: 3 });
}, 15000);
