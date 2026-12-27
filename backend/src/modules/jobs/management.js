import { getPool } from '../../database/pool.js';
import { transaction } from '../../database/transaction.js';
import { history, publicJob } from './service.js';
import { AppError } from '../../shared/errors.js';
import { fingerprint, futureTime, object, text, uuid } from './validation.js';
import { integer } from '../../shared/config.js';

const notFound = () => new AppError(404, 'NOT_FOUND', 'Record not found');
const conflict = () => new AppError(409, 'STATE_CONFLICT', 'Operation is not allowed in the current state');
const invalid = (message) => new AppError(400, 'INVALID_REQUEST', message);
function publicEntry(row) {
  return { dlqId: row.id, jobId: row.job_id, replayId: row.replay_id, type: row.job_type,
    status: row.status, failureReason: row.failure_reason, errorClass: row.error_class,
    totalAttempts: row.total_attempts, finalAttemptId: row.final_attempt_id, movedAt: row.moved_at,
    resolvedAt: row.resolved_at, discardReason: row.discard_reason };
}
function publicReplay(row) { return { replayId: row.id, jobId: row.job_id, dlqId: row.dlq_entry_id, status: row.status, attemptLimit: row.attempt_limit, createdAt: row.created_at }; }

export function createManagement(database = getPool, env = process.env) {
  const pool = () => typeof database === 'function' ? database() : database;
  async function change(clientId, jobId, when) {
    return transaction(async (client) => {
      const job = (await client.query('SELECT * FROM jobs WHERE id=$1 AND client_id=$2 FOR UPDATE', [jobId, clientId])).rows[0];
      if (!job) throw notFound();
      if (!when && job.status === 'cancelled') return publicJob(job);
      if (!['queued', 'scheduled'].includes(job.status) || job.started_at) throw conflict();
      if (when) futureTime(when);
      const status = when ? 'scheduled' : 'cancelled';
      const updated = (await client.query(`UPDATE jobs SET status=$2,scheduled_at=CASE WHEN $3::timestamptz IS NULL THEN scheduled_at ELSE $3 END,
        cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() ELSE NULL END,
        schedule_version=schedule_version+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING *`, [jobId, status, when])).rows[0];
      if (job.status !== status) await history(client, job, status, 'api', when ? 'Schedule changed' : 'Cancellation requested');
      await client.query('INSERT INTO outbox_events(job_id,event_type,event_payload) VALUES($1,$2,$3)', [jobId, when ? 'job.reschedule' : 'job.cancel', { jobId, scheduleVersion: updated.schedule_version }]);
      return publicJob(updated);
    }, pool());
  }
  return {
    cancel: (clientId, jobId) => change(clientId, jobId, null),
    reschedule: (clientId, jobId, body) => {
      if (!object(body) || Object.keys(body).some((k) => k !== 'scheduledAt')) throw invalid('Only scheduledAt is accepted');
      return change(clientId, jobId, futureTime(body.scheduledAt));
    },
    async list(clientId, query) {
      if (Object.keys(query).some((k) => !['limit', 'cursor', 'status', 'jobType'].includes(k))) throw invalid('Unknown query field');
      const limit = query.limit === undefined ? 20 : Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit must be between 1 and 100');
      if (query.status && !['open', 'replayed', 'discarded'].includes(query.status)) throw invalid('Invalid DLQ status');
      if (query.jobType && !['email', 'report', 'webhook'].includes(query.jobType)) throw invalid('Invalid jobType');
      let time = null, id = null;
      if (query.cursor) {
        try {
          if (typeof query.cursor !== 'string' || query.cursor.length > 512) throw new Error();
          const value = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
          time = value.time; id = uuid(value.id);
          if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) throw new Error();
        } catch { throw invalid('Invalid cursor'); }
      }
      // Preserve PostgreSQL microseconds in the cursor; JS Date only keeps milliseconds.
      const rows = (await pool().query(`SELECT d.*,j.job_type,d.moved_at::text AS cursor_time FROM dlq_entries d JOIN jobs j ON j.id=d.job_id
        WHERE j.client_id=$1 AND ($2::text IS NULL OR d.status=$2) AND ($3::text IS NULL OR j.job_type=$3)
        AND ($4::timestamptz IS NULL OR (d.moved_at,d.id)<($4::timestamptz,$5::uuid))
        ORDER BY d.moved_at DESC,d.id DESC LIMIT $6`, [clientId, query.status || null, query.jobType || null, time, id, limit + 1])).rows;
      const hasMore = rows.length > limit; const entries = rows.slice(0, limit); const last = entries.at(-1);
      return { entries: entries.map(publicEntry), pagination: { limit, hasMore, nextCursor: hasMore ? Buffer.from(JSON.stringify({ time: last.cursor_time, id: last.id })).toString('base64url') : null } };
    },
    async inspect(clientId, id) {
      const row = (await pool().query('SELECT d.*,j.job_type FROM dlq_entries d JOIN jobs j ON j.id=d.job_id WHERE d.id=$1 AND j.client_id=$2', [id, clientId])).rows[0];
      if (!row) throw notFound();
      return { ...publicEntry(row), replayAvailable: row.status === 'open' };
    },
    async discard(clientId, id, body = {}) {
      if (!object(body) || Object.keys(body).some((k) => k !== 'reason')) throw invalid('Only reason is accepted');
      const reason = body.reason === undefined ? null : text(body.reason, 'reason', 2000);
      return transaction(async (client) => {
        const row = (await client.query('SELECT d.*,j.job_type FROM dlq_entries d JOIN jobs j ON j.id=d.job_id WHERE d.id=$1 AND j.client_id=$2 FOR UPDATE OF d', [id, clientId])).rows[0];
        if (!row) throw notFound();
        if (row.status !== 'open') throw conflict();
        const updated = (await client.query("UPDATE dlq_entries SET status='discarded',resolved_at=clock_timestamp(),discard_reason=$2 WHERE id=$1 RETURNING *", [id, reason])).rows[0];
        return publicEntry({ ...updated, job_type: row.job_type });
      }, pool());
    },
    async replay(clientId, id, key, body = {}) {
      if (!object(body) || Object.keys(body).some((k) => !['reason', 'attemptLimit'].includes(k))) throw invalid('Unknown replay field');
      const input = { reason: body.reason === undefined ? null : text(body.reason, 'reason', 2000), attemptLimit: body.attemptLimit ?? 3 };
      if (!Number.isInteger(input.attemptLimit) || input.attemptLimit < 1 || input.attemptLimit > integer(env, 'REPLAY_MAX_ATTEMPTS', 10)) throw invalid('Invalid replay attemptLimit');
      return transaction(async (client) => {
        // Lock job then DLQ, matching worker lock ordering and serializing admission per logical job.
        const identity = (await client.query('SELECT d.job_id FROM dlq_entries d JOIN jobs j ON j.id=d.job_id WHERE d.id=$1 AND j.client_id=$2', [id, clientId])).rows[0];
        if (!identity) throw notFound();
        await client.query('SELECT id FROM jobs WHERE id=$1 FOR UPDATE', [identity.job_id]);
        const entry = (await client.query('SELECT * FROM dlq_entries WHERE id=$1 FOR UPDATE', [id])).rows[0];
        const hash = fingerprint(input);
        const existing = (await client.query('SELECT * FROM job_replays WHERE dlq_entry_id=$1 AND idempotency_key=$2', [id, key])).rows[0];
        if (existing) {
          if (existing.request_fingerprint !== hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Replay key belongs to a different request');
          return { created: false, replay: publicReplay(existing) };
        }
        if (entry.status !== 'open') throw conflict();
        const rows = (await client.query('SELECT status FROM job_replays WHERE job_id=$1', [entry.job_id])).rows;
        if (rows.length >= integer(env, 'MAX_REPLAYS_PER_JOB', 5) || rows.some((r) => ['pending', 'processing'].includes(r.status))) throw conflict();
        const replay = (await client.query(`INSERT INTO job_replays(job_id,dlq_entry_id,requested_by,reason,attempt_limit,idempotency_key,request_fingerprint)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [entry.job_id, id, clientId, input.reason, input.attemptLimit, key, hash])).rows[0];
        const event = (await client.query("INSERT INTO outbox_events(job_id,event_type,event_payload) VALUES($1,'job.replay',$2) RETURNING id", [entry.job_id, { jobId: entry.job_id, replayId: replay.id }])).rows[0];
        await client.query('UPDATE job_replays SET outbox_event_id=$2 WHERE id=$1', [replay.id, event.id]);
        await client.query("UPDATE dlq_entries SET status='replayed',resolved_at=clock_timestamp() WHERE id=$1", [id]);
        return { created: true, replay: publicReplay(replay) };
      }, pool());
    },
  };
}
