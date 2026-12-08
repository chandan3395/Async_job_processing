import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { databaseConfig } from '../src/database/config.js';
import { query, closePool } from '../src/database/pool.js';
import { runMigrations } from '../src/database/migrate.js';

const databaseName = `schema_test_${randomUUID().replaceAll('-', '')}`;
const tables = ['jobs', 'idempotency_records', 'outbox_events', 'execution_attempts',
  'job_operations', 'dlq_entries', 'job_replays', 'job_status_history'];
let database;
let client;
let created = false;
let firstRun;
let secondRun;
let originalCatalog;

async function catalog() {
  return (await database.query("SELECT oid, relname, relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace ORDER BY oid")).rows;
}

beforeAll(async () => {
  await query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  database = new pg.Pool({ ...databaseConfig(), database: databaseName });
  firstRun = await runMigrations({ database });
  originalCatalog = await catalog();
  secondRun = await runMigrations({ database });
}, 15000);

afterAll(async () => {
  try {
    if (database) await database.end();
    if (created) await query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await closePool();
  }
}, 15000);

beforeEach(async () => {
  client = await database.connect();
  await client.query('BEGIN');
});

afterEach(async () => {
  if (client) {
    await client.query('ROLLBACK');
    client.release();
    client = undefined;
  }
});

async function rejected(sql, values, code) {
  await client.query('SAVEPOINT expected_failure');
  try {
    await expect(client.query(sql, values)).rejects.toMatchObject({ code });
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT expected_failure');
    await client.query('RELEASE SAVEPOINT expected_failure');
  }
}

async function insert(table, values) {
  const columns = Object.keys(values);
  const parameters = columns.map((_, index) => `$${index + 1}`).join(', ');
  return (await client.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${parameters}) RETURNING *`, Object.values(values))).rows[0];
}

async function job(clientId = 'test-client') {
  return insert('jobs', { client_id: clientId, job_type: 'email', payload: { to: 'example@example.test' } });
}

async function attempt(jobId, replayId = null, number = 1) {
  // Use the database clock for both endpoints; JS Date loses PG microseconds.
  return (await client.query(`INSERT INTO execution_attempts
    (job_id, replay_id, attempt_number, worker_id, queue_name, status, finished_at)
    VALUES ($1, $2, $3, 'worker-1', 'email', 'failed', CURRENT_TIMESTAMP) RETURNING *`,
  [jobId, replayId, number])).rows[0];
}

async function deadLetter(jobId, finalAttempt, replayId = null) {
  return insert('dlq_entries', { job_id: jobId, replay_id: replayId, final_attempt_id: finalAttempt,
    failure_reason: 'terminal test failure', total_attempts: 1 });
}

async function fixture() {
  const original = await job();
  const originalAttempt = await attempt(original.id);
  const dlq = await deadLetter(original.id, originalAttempt.id);
  const event = await insert('outbox_events', { job_id: original.id, event_type: 'replay.requested' });
  const replay = await insert('job_replays', { job_id: original.id, dlq_entry_id: dlq.id,
    outbox_event_id: event.id, requested_by: 'operator' });
  const replayAttempt = await attempt(original.id, replay.id);
  return { original, originalAttempt, dlq, event, replay, replayAttempt };
}

async function operation(jobId, replayId = null, key = randomUUID()) {
  return insert('job_operations', { job_id: jobId, replay_id: replayId,
    operation_type: 'send_email', provider: 'test-provider', provider_idempotency_key: key, request_fingerprint: 'fingerprint' });
}

test('migration creates exactly eight application tables with UUID primary keys and repeat execution changes nothing', async () => {
  expect(firstRun.applied).toEqual(['20261207010000_core_schema.sql', '20261208020000_job_management.sql', '20261208030000_operation_retry_schedule.sql']);
  expect(secondRun).toEqual({ applied: [], alreadyApplied: 3 });
  expect(await catalog()).toEqual(originalCatalog);
  const actual = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
  expect(actual.rows.map((row) => row.tablename)).toEqual([...tables, 'schema_migrations'].sort());
  const keys = await client.query(`SELECT c.table_name, c.data_type FROM information_schema.columns c
    JOIN information_schema.key_column_usage k USING (table_schema, table_name, column_name)
    JOIN information_schema.table_constraints t USING (constraint_schema, constraint_name, table_name)
    WHERE c.table_schema = 'public' AND t.constraint_type = 'PRIMARY KEY' AND c.table_name <> 'schema_migrations'`);
  expect(keys.rows).toHaveLength(8);
  expect(keys.rows.every((row) => row.data_type === 'uuid')).toBe(true);
});

test('every child table references jobs and circular links are deferrable', async () => {
  const { rows } = await client.query(`SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent, condeferrable
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`);
  expect(rows.filter((row) => row.parent === 'jobs').map((row) => row.child).sort()).toEqual(tables.filter((name) => name !== 'jobs').sort());
  for (const [child, parent] of [['job_replays', 'dlq_entries'], ['dlq_entries', 'job_replays'], ['execution_attempts', 'job_replays']]) {
    expect(rows).toContainEqual({ child, parent, condeferrable: true });
  }
});

test('idempotency is scoped by client, has exactly 24-hour retention, and prevents cross-client job links', async () => {
  const first = await job('client-a');
  const second = await job('client-b');
  await insert('idempotency_records', { client_id: 'client-a', idempotency_key: 'key', request_fingerprint: 'fp', job_id: first.id });
  await insert('idempotency_records', { client_id: 'client-b', idempotency_key: 'key', request_fingerprint: 'fp', job_id: second.id });
  await rejected("INSERT INTO idempotency_records (client_id, idempotency_key, request_fingerprint, job_id) VALUES ('client-a', 'key', 'other', $1)", [first.id], '23505');
  await rejected("INSERT INTO idempotency_records (client_id, idempotency_key, request_fingerprint, job_id) VALUES ('client-a', 'other-key', 'fp', $1)", [second.id], '23503');
  expect((await client.query('SELECT EXTRACT(EPOCH FROM expires_at - created_at)::integer AS seconds FROM idempotency_records')).rows)
    .toEqual([{ seconds: 86400 }, { seconds: 86400 }]);
  await rejected("UPDATE idempotency_records SET expires_at = created_at + INTERVAL '25 hours'", [], '23514');
  await client.query("UPDATE idempotency_records SET created_at = CURRENT_TIMESTAMP - INTERVAL '25 hours', expires_at = CURRENT_TIMESTAMP - INTERVAL '1 hour'");
  await rejected("INSERT INTO idempotency_records (client_id, idempotency_key, request_fingerprint, job_id) VALUES ('client-a', 'key', 'fp', $1)", [first.id], '23505');
  await client.query('DELETE FROM idempotency_records WHERE expires_at <= CURRENT_TIMESTAMP');
  await insert('idempotency_records', { client_id: 'client-a', idempotency_key: 'key', request_fingerprint: 'fp', job_id: first.id });
});

test('attempt numbering and operation identities are unique within each original/replay run', async () => {
  const f = await fixture();
  await attempt(f.original.id, null, 2);
  await rejected("INSERT INTO execution_attempts (job_id, attempt_number, worker_id, queue_name) VALUES ($1, 1, 'w', 'q')", [f.original.id], '23505');
  await rejected("INSERT INTO execution_attempts (job_id, replay_id, attempt_number, worker_id, queue_name) VALUES ($1, $2, 1, 'w', 'q')", [f.original.id, f.replay.id], '23505');
  const originalOperation = await operation(f.original.id);
  const replayOperation = await operation(f.original.id, f.replay.id);
  expect(originalOperation.provider_idempotency_key).not.toBe(replayOperation.provider_idempotency_key);
  await rejected('UPDATE job_operations SET replay_id = NULL WHERE id = $1', [replayOperation.id], '23505');
  await rejected('UPDATE job_operations SET replay_id = $1 WHERE id = $2', [f.replay.id, originalOperation.id], '23505');
  const nextReplay = await insert('job_replays', { job_id: f.original.id, dlq_entry_id: f.dlq.id, requested_by: 'operator' });
  await attempt(f.original.id, nextReplay.id, 1);
  await operation(f.original.id, nextReplay.id);
  await rejected('UPDATE job_operations SET provider_idempotency_key = $1 WHERE id = $2', [originalOperation.provider_idempotency_key, replayOperation.id], '23505');
});

test('cross-job and cross-run references fail including nullable original-run references', async () => {
  const f = await fixture();
  const other = await job();
  const otherAttempt = await attempt(other.id);
  const replayDlq = await deadLetter(f.original.id, f.replayAttempt.id, f.replay.id);
  const history = await insert('job_status_history', { job_id: f.original.id, to_status: 'failed', source: 'worker', attempt_id: f.originalAttempt.id });
  await rejected('UPDATE execution_attempts SET job_id = $1 WHERE id = $2', [other.id, f.replayAttempt.id], '23503');
  const op = await operation(f.original.id, f.replay.id);
  await rejected('UPDATE job_operations SET job_id = $1 WHERE id = $2', [other.id, op.id], '23503');
  await rejected('UPDATE dlq_entries SET final_attempt_id = $1 WHERE id = $2', [otherAttempt.id, f.dlq.id], '23503');
  await rejected('UPDATE dlq_entries SET final_attempt_id = $1 WHERE id = $2', [f.replayAttempt.id, f.dlq.id], '23503');
  await rejected('UPDATE dlq_entries SET replay_id = NULL WHERE id = $1', [replayDlq.id], '23503');
  await rejected("INSERT INTO job_status_history (job_id, to_status, source, attempt_id) VALUES ($1, 'failed', 'worker', $2)", [f.original.id, f.replayAttempt.id], '23503');
  expect(history.run_id).toBe(f.original.id);
  const otherEvent = await insert('outbox_events', { job_id: other.id, event_type: 'queued' });
  await rejected('UPDATE job_replays SET outbox_event_id = $1 WHERE id = $2', [otherEvent.id, f.replay.id], '23503');
  await rejected('UPDATE job_replays SET job_id = $1 WHERE id = $2', [other.id, f.replay.id], '23503');
  await rejected('DELETE FROM jobs WHERE id = $1', [f.original.id], '23503');
});

test('a failed replay can have its own DLQ and subsequent replay without changing the original history', async () => {
  const f = await fixture();
  await client.query("UPDATE jobs SET status = 'failed' WHERE id = $1", [f.original.id]);
  await insert('job_status_history', { job_id: f.original.id, from_status: 'processing', to_status: 'failed', source: 'worker', attempt_id: f.originalAttempt.id });
  await client.query("UPDATE job_replays SET status = 'failed' WHERE id = $1", [f.replay.id]);
  const replayDlq = await deadLetter(f.original.id, f.replayAttempt.id, f.replay.id);
  const nextReplay = await insert('job_replays', { job_id: f.original.id, dlq_entry_id: replayDlq.id, requested_by: 'operator', attempt_limit: 2 });
  await attempt(f.original.id, nextReplay.id);
  expect((await client.query('SELECT status FROM jobs WHERE id = $1', [f.original.id])).rows[0].status).toBe('failed');
  expect((await client.query('SELECT id FROM execution_attempts WHERE job_id = $1', [f.original.id])).rows).toHaveLength(3);
  expect((await client.query('SELECT id FROM dlq_entries WHERE job_id = $1', [f.original.id])).rows).toHaveLength(2);
  expect((await client.query('SELECT id FROM job_status_history WHERE job_id = $1', [f.original.id])).rows).toHaveLength(1);
});

test('deferred FKs allow safe out-of-order insertion and reject unresolved references', async () => {
  const original = await job();
  const final = await attempt(original.id);
  const dlqId = randomUUID();
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  await insert('job_replays', { job_id: original.id, dlq_entry_id: dlqId, requested_by: 'operator' });
  await insert('dlq_entries', { id: dlqId, job_id: original.id, final_attempt_id: final.id, failure_reason: 'failed', total_attempts: 1 });
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  await insert('job_replays', { job_id: original.id, dlq_entry_id: randomUUID(), requested_by: 'operator' });
  await rejected('SET CONSTRAINTS ALL IMMEDIATE', [], '23503');
});

const statuses = [
  ['jobs', ['queued', 'scheduled', 'processing', 'retrying', 'completed', 'failed', 'cancelled']],
  ['job_replays', ['pending', 'processing', 'completed', 'failed', 'cancelled']],
  ['outbox_events', ['pending', 'publishing', 'published', 'failed']],
  ['execution_attempts', ['processing', 'succeeded', 'failed']],
  ['job_operations', ['pending', 'in_progress', 'succeeded', 'failed']],
  ['dlq_entries', ['open', 'replayed', 'discarded']],
];

test.each(statuses)('%s accepts the agreed statuses and rejects unknown values', async (table, values) => {
  const f = await fixture();
  await operation(f.original.id);
  for (const status of values) {
    let extra = '';
    if (table === 'jobs') extra = ', scheduled_at = CURRENT_TIMESTAMP';
    if (table === 'outbox_events') extra = ", locked_by = 'publisher', locked_until = CURRENT_TIMESTAMP + INTERVAL '1 hour', published_at = CASE WHEN $1 = 'published' THEN CURRENT_TIMESTAMP ELSE NULL END";
    if (table === 'execution_attempts') extra = ", finished_at = CASE WHEN $1 = 'processing' THEN NULL ELSE CURRENT_TIMESTAMP END";
    if (table === 'job_operations') extra = ", lease_owner = 'worker', lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour', lease_generation = 1";
    await client.query(`UPDATE ${table} SET status = $1${extra}`, [status]);
  }
  await rejected(`UPDATE ${table} SET status = 'invalid'`, [], '23514');
});

test('history accepts only job statuses, allows initial NULL status, and is append-only', async () => {
  const original = await job();
  for (const status of statuses[0][1]) {
    await insert('job_status_history', { job_id: original.id, from_status: null, to_status: status, source: 'test' });
  }
  for (const [from, to] of [['invalid', 'queued'], ['queued', 'invalid']]) {
    await rejected('INSERT INTO job_status_history (job_id, from_status, to_status, source) VALUES ($1, $2, $3, $4)', [original.id, from, to, 'test'], '23514');
  }
  await rejected("UPDATE job_status_history SET reason = 'changed'", [], '55000');
  await rejected('DELETE FROM job_status_history', [], '55000');
  await rejected('TRUNCATE job_status_history', [], '55000');
});

test('lease, counter, timestamp and finite attempt-limit checks reject invalid values', async () => {
  const f = await fixture();
  await operation(f.original.id);
  const invalid = [
    "UPDATE jobs SET max_attempts = 0", "UPDATE jobs SET payload_version = 0", "UPDATE jobs SET job_type = 'unknown'",
    "UPDATE job_replays SET attempt_limit = 0", "UPDATE execution_attempts SET attempt_number = 0",
    "UPDATE execution_attempts SET duration_ms = -1", "UPDATE execution_attempts SET finished_at = started_at - INTERVAL '1 second'",
    "UPDATE outbox_events SET attempt_count = -1", "UPDATE outbox_events SET locked_by = 'worker'",
    "UPDATE outbox_events SET status = 'publishing'", "UPDATE job_operations SET lease_generation = -1",
    "UPDATE job_operations SET lease_owner = 'worker'", "UPDATE job_operations SET status = 'in_progress'",
    "UPDATE job_operations SET lease_owner = 'worker', lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour'",
    "UPDATE dlq_entries SET total_attempts = 0", "UPDATE dlq_entries SET resolved_at = moved_at - INTERVAL '1 second'",
  ];
  for (const sql of invalid) await rejected(sql, [], '23514');
  await client.query("UPDATE job_operations SET status = 'in_progress', lease_owner = 'worker', lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour', lease_generation = 1");
});

test('important query and cleanup indexes exist and nullable-run identity indexes are partial/unique', async () => {
  const { rows } = await client.query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'");
  const indexes = new Map(rows.map((row) => [row.indexname, row.indexdef]));
  for (const name of ['jobs_client_created_idx', 'jobs_status_created_idx', 'jobs_scheduled_idx', 'idempotency_expiry_idx',
    'outbox_due_idx', 'outbox_lease_idx', 'outbox_cleanup_idx', 'attempts_job_run_created_idx', 'operations_lease_idx',
    'dlq_open_idx', 'replays_job_created_idx', 'replays_dlq_idx', 'history_job_time_idx']) {
    expect(indexes.has(name)).toBe(true);
  }
  for (const name of ['attempts_original_number_uq', 'attempts_replay_number_uq', 'operations_original_identity_uq', 'operations_replay_identity_uq']) {
    expect(indexes.get(name)).toMatch(/CREATE UNIQUE INDEX/);
    expect(indexes.get(name)).toMatch(/WHERE.*replay_id IS (NOT )?NULL/);
  }
  expect(indexes.get('idempotency_expiry_idx')).not.toMatch(/WHERE/);
});
