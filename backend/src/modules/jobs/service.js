import { getPool } from '../../database/pool.js';
import { transaction } from '../../database/transaction.js';
import { fingerprint, futureTime, uuid } from './validation.js';
import { queueDefaults } from '../../queue/queues.js';
import { AppError } from '../../shared/errors.js';
import { integer } from '../../shared/config.js';

export function publicJob(row) {
  return { jobId: row.id, type: row.job_type, status: row.status, priority: row.priority,
    scheduledAt: row.scheduled_at, createdAt: row.created_at, updatedAt: row.updated_at,
    startedAt: row.started_at, completedAt: row.completed_at, cancelledAt: row.cancelled_at };
}
export async function history(client, job, to, source, reason = null, attemptId = null) {
  await client.query(`INSERT INTO job_status_history (job_id,from_status,to_status,source,reason,attempt_id)
    VALUES ($1,$2,$3,$4,$5,$6)`, [job.id, job.status, to, source, reason, attemptId]);
}
export function createJobService(database = getPool, env = process.env) {
  const pool = () => typeof database === 'function' ? database() : database;
  return {
    async submit(clientId, key, input) {
      const hash = fingerprint(input);
      return transaction(async (client) => {
        // Serialize only the client/key identity, including expiry/replacement.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([clientId, key])]);
        await client.query('DELETE FROM idempotency_records WHERE client_id=$1 AND idempotency_key=$2 AND expires_at <= clock_timestamp()', [clientId, key]);
        const existing = (await client.query(`SELECT i.request_fingerprint,j.* FROM idempotency_records i JOIN jobs j ON j.id=i.job_id WHERE i.client_id=$1 AND i.idempotency_key=$2`, [clientId, key])).rows[0];
        if (existing) {
          if (existing.request_fingerprint !== hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key belongs to a different request');
          return { created: false, job: publicJob(existing) };
        }
        if (input.scheduledAt) futureTime(input.scheduledAt);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [input.type]);
        if (env.DEMO_SIMULATION === 'true') {
          const recent = (await client.query("SELECT count(*)::int AS n FROM jobs WHERE job_type=$1 AND created_at > clock_timestamp()-interval '1 minute'", [input.type])).rows[0].n;
          if (recent >= 200) throw new AppError(503, 'DEMO_CAPACITY', 'Demo workload capacity reached; retry later');
        }
        const backlog = (await client.query(`SELECT count(*)::int AS count,
          COALESCE(EXTRACT(EPOCH FROM clock_timestamp()-MIN(updated_at) FILTER(WHERE status IN ('queued','retrying')))*1000,0)::float AS oldest_ms
          FROM jobs WHERE job_type=$1 AND status IN ('queued','scheduled','retrying')`, [input.type])).rows[0];
        if (backlog.count >= integer(env, 'MAX_PENDING_JOBS_PER_TYPE', 10000) || backlog.oldest_ms >= integer(env, 'MAX_BACKLOG_AGE_MS', 3600000)) {
          throw new AppError(503, 'BACKPRESSURE', 'Workload backlog is at capacity; retry later with the same idempotency key');
        }
        const row = (await client.query(`INSERT INTO jobs (client_id,job_type,status,payload,priority,scheduled_at,max_attempts)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [clientId, input.type, input.scheduledAt ? 'scheduled' : 'queued', input.payload, input.priority, input.scheduledAt, queueDefaults(env).attempts])).rows[0];
        await client.query(`INSERT INTO idempotency_records(client_id,idempotency_key,request_fingerprint,job_id) VALUES($1,$2,$3,$4)`, [clientId, key, hash, row.id]);
        await client.query(`INSERT INTO outbox_events(job_id,event_type,event_payload) VALUES($1,'job.submit',$2)`, [row.id, { jobId: row.id, scheduleVersion: 0 }]);
        await history(client, { id: row.id, status: null }, row.status, 'api');
        return { created: true, job: publicJob(row) };
      }, pool());
    },
    async get(clientId, jobId) {
      const row = (await pool().query('SELECT * FROM jobs WHERE id=$1 AND client_id=$2', [jobId, clientId])).rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Job not found');
      return publicJob(row);
    },
    async list(clientId, query = {}) {
      const invalid = () => { throw new AppError(400, 'INVALID_REQUEST', 'Invalid job list parameters'); };
      if (Object.keys(query).some(k => !['limit','cursor','type','status','jobId'].includes(k))) invalid();
      const limit = query.limit === undefined ? 20 : Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
      if (query.type && !['email','report','webhook'].includes(query.type)) invalid();
      if (query.status && !['queued','scheduled','processing','retrying','completed','failed','cancelled'].includes(query.status)) invalid();
      if (query.jobId) uuid(query.jobId);
      let time = null, id = null;
      if (query.cursor) {
        try {
          if (typeof query.cursor !== 'string' || query.cursor.length > 512) invalid();
          const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
          time = cursor.time; id = uuid(cursor.id);
          if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) invalid();
        } catch { invalid(); }
      }
      const rows = (await pool().query(`SELECT j.*,j.created_at::text AS cursor_time,
        (SELECT count(*)::int FROM execution_attempts a WHERE a.job_id=j.id AND a.replay_id IS NULL) AS attempts,
        (SELECT COALESCE(sum(duration_ms),0)::text FROM execution_attempts a WHERE a.job_id=j.id AND a.replay_id IS NULL) AS duration_ms
        FROM jobs j WHERE client_id=$1 AND ($2::text IS NULL OR job_type=$2)
        AND ($3::text IS NULL OR status=$3) AND ($4::uuid IS NULL OR j.id=$4)
        AND ($5::timestamptz IS NULL OR (j.created_at,j.id)<($5::timestamptz,$6::uuid))
        ORDER BY j.created_at DESC,j.id DESC LIMIT $7`,
      [clientId, query.type || null, query.status || null, query.jobId || null, time, id, limit + 1])).rows;
      const hasMore = rows.length > limit;
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return { entries: items.map(r => ({ ...publicJob(r), attempts: r.attempts, maxAttempts: r.max_attempts,
        durationMs: r.duration_ms === '0' ? null : Number(r.duration_ms) })),
      pagination: { limit, hasMore, nextCursor: hasMore ? Buffer.from(JSON.stringify({ time: last.cursor_time, id: last.id })).toString('base64url') : null } };
    },
    async details(clientId, jobId) {
      const db = pool();
      const row = (await db.query('SELECT * FROM jobs WHERE id=$1 AND client_id=$2', [jobId, clientId])).rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Job not found');
      const [attempts, historyRows, operations, replays] = await Promise.all([
        db.query('SELECT id,replay_id,attempt_number,worker_id,queue_name,status,error_class,error_code,failure_reason,duration_ms,started_at,finished_at FROM execution_attempts WHERE job_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100', [jobId]),
        db.query('SELECT id,from_status,to_status,source,attempt_id,replay_id,reason,created_at FROM job_status_history WHERE job_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100', [jobId]),
        db.query('SELECT id,replay_id,operation_type,provider,status,provider_reference,last_error,next_attempt_at,created_at,updated_at FROM job_operations WHERE job_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100', [jobId]),
        db.query('SELECT id,dlq_entry_id,status,reason,attempt_limit,created_at,started_at,completed_at FROM job_replays WHERE job_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100', [jobId]),
      ]);
      return { ...publicJob(row), payload: row.payload, maxAttempts: row.max_attempts, attempts: attempts.rows, history: historyRows.rows,
        operations: operations.rows, replays: replays.rows, historyLimit: 100 };
    },
  };
}
