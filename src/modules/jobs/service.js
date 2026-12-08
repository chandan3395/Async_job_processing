import { getPool } from '../../database/pool.js';
import { transaction } from '../../database/transaction.js';
import { fingerprint, futureTime } from './validation.js';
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
  };
}
