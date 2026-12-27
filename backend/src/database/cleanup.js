import { getPool, closePool } from './pool.js';

// Bounded, explicit retention cleanup. Never deletes jobs, attempts or history.
try {
  const result = await getPool().query(`WITH expired AS (
    SELECT id FROM idempotency_records WHERE expires_at<=clock_timestamp()
    ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  ) DELETE FROM idempotency_records WHERE id IN (SELECT id FROM expired)`);
  console.log(JSON.stringify({ expiredIdempotencyRecordsDeleted: result.rowCount }));
} catch {
  console.error('Idempotency cleanup failed.'); process.exitCode = 1;
} finally { await closePool(); }
