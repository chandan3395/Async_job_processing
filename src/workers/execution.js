import { randomUUID } from 'node:crypto';
import { getPool } from '../database/pool.js';
import { transaction } from '../database/transaction.js';
import { fingerprint } from '../modules/jobs/validation.js';
import { history } from '../modules/jobs/service.js';
import { integer } from '../shared/config.js';

export function createExecution({ database = getPool, env = process.env } = {}) {
  const pool = () => typeof database === 'function' ? database() : database;
  const leaseMs = integer(env, 'OPERATION_LEASE_MS', 30000, 1000);
  const backoffMs = integer(env, 'JOB_BACKOFF_MS', 1000);
  async function setStatus(client, job, replay, status, attemptId = null) {
    if (replay) {
      await client.query(`UPDATE job_replays SET status=$2,
        started_at=CASE WHEN $2='processing' THEN COALESCE(started_at,clock_timestamp()) ELSE started_at END,
        completed_at=CASE WHEN $2 IN ('completed','failed') THEN clock_timestamp() ELSE completed_at END WHERE id=$1`, [replay.id, status === 'retrying' ? 'pending' : status]);
    } else {
      await history(client, job, status, 'worker', null, attemptId);
      await client.query(`UPDATE jobs SET status=$2,updated_at=clock_timestamp(),
        started_at=CASE WHEN $2='processing' THEN COALESCE(started_at,clock_timestamp()) ELSE started_at END,
        completed_at=CASE WHEN $2 IN ('completed','failed') THEN clock_timestamp() ELSE completed_at END WHERE id=$1`, [job.id, status]);
      job.status = status;
    }
  }
  async function dlq(client, job, replay, attempt, reason, errorClass) {
    await client.query(`INSERT INTO dlq_entries(job_id,replay_id,final_attempt_id,failure_reason,error_class,total_attempts)
      VALUES($1,$2,$3,$4,$5,$6)`, [job.id, replay?.id || null, attempt.id, reason, errorClass, attempt.attempt_number]);
    await setStatus(client, job, replay, 'failed', replay ? null : attempt.id);
  }
  async function claim({ jobId, replayId = null, scheduleVersion = 0, queueName, bullmqJobId, workerId, provider }) {
    return transaction(async (client) => {
      const job = (await client.query('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [jobId])).rows[0];
      if (!job || job.job_type !== queueName) return { action: 'skip' };
      const replay = replayId ? (await client.query('SELECT * FROM job_replays WHERE id=$1 AND job_id=$2 FOR UPDATE', [replayId, jobId])).rows[0] : null;
      if (replayId && !replay) return { action: 'skip' };
      if (!replay && scheduleVersion !== job.schedule_version) return { action: 'skip' };
      if (['completed', 'failed', 'cancelled'].includes(replay ? replay.status : job.status)) return { action: 'skip' };
      if (!replay && job.scheduled_at && job.scheduled_at.getTime() > Date.now()) return { action: 'defer', until: job.scheduled_at.getTime() };
      let operation = (await client.query(`SELECT * FROM job_operations WHERE job_id=$1 AND replay_id IS NOT DISTINCT FROM $2::uuid AND operation_type=$3 AND provider=$4 FOR UPDATE`, [jobId, replayId, queueName, provider])).rows[0];
      if (!operation) {
        operation = (await client.query(`INSERT INTO job_operations(job_id,replay_id,operation_type,provider,provider_idempotency_key,request_fingerprint)
          VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [jobId, replayId, queueName, provider, `run-${replayId || jobId}`, fingerprint(job.payload)])).rows[0];
      }
      if (operation.request_fingerprint !== fingerprint(job.payload)) throw new Error('Operation payload changed');
      if (operation.status === 'succeeded') return { action: 'skip' };
      const active = (await client.query('SELECT lease_expires_at > clock_timestamp() AS active FROM job_operations WHERE id=$1', [operation.id])).rows[0].active;
      if (active) return { action: 'defer', until: operation.lease_expires_at.getTime() + 50 };
      const retry = (await client.query('SELECT next_attempt_at > clock_timestamp() AS waiting FROM job_operations WHERE id=$1', [operation.id])).rows[0];
      if (retry.waiting) return { action: 'defer', until: operation.next_attempt_at.getTime() };
      // Interrupted attempts remain durable and count toward the bounded run budget.
      await client.query(`UPDATE execution_attempts SET status='failed',finished_at=clock_timestamp(),
        failure_reason='Worker lease expired',error_class='transient',error_code='LEASE_EXPIRED',
        duration_ms=GREATEST(0,EXTRACT(EPOCH FROM clock_timestamp()-started_at)*1000)::bigint
        WHERE job_id=$1 AND replay_id IS NOT DISTINCT FROM $2::uuid AND status='processing'`, [jobId, replayId]);
      const last = (await client.query(`SELECT * FROM execution_attempts WHERE job_id=$1 AND replay_id IS NOT DISTINCT FROM $2::uuid ORDER BY attempt_number DESC LIMIT 1`, [jobId, replayId])).rows[0];
      const limit = replay ? replay.attempt_limit : job.max_attempts;
      if (last && last.attempt_number >= limit) {
        await client.query("UPDATE job_operations SET status='failed',lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=$1", [operation.id]);
        await dlq(client, job, replay, last, 'Attempt budget exhausted after interrupted execution', 'transient');
        return { action: 'skip' };
      }
      const owner = `${workerId}-${randomUUID()}`;
      operation = (await client.query(`UPDATE job_operations SET status='in_progress',lease_owner=$2,next_attempt_at=NULL,
        lease_generation=lease_generation+1,lease_expires_at=clock_timestamp()+($3*interval '1 millisecond'),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING *`, [operation.id, owner, leaseMs])).rows[0];
      const attempt = (await client.query(`INSERT INTO execution_attempts(job_id,replay_id,attempt_number,bullmq_job_id,worker_id,queue_name)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [jobId, replayId, (last?.attempt_number || 0) + 1, bullmqJobId, workerId, queueName])).rows[0];
      if (!replay && job.status === 'scheduled') await setStatus(client, job, null, 'queued');
      if ((replay ? replay.status : job.status) !== 'processing') await setStatus(client, job, replay, 'processing', replay ? null : attempt.id);
      return { action: 'execute', job, replay, operation, attempt, limit };
    }, pool());
  }
  async function renew(context) {
    const { operation } = context;
    const result = await pool().query(`UPDATE job_operations SET lease_expires_at=clock_timestamp()+($4*interval '1 millisecond'),updated_at=clock_timestamp()
      WHERE id=$1 AND lease_owner=$2 AND lease_generation=$3 AND status='in_progress' AND lease_expires_at>clock_timestamp()`,
    [operation.id, operation.lease_owner, operation.lease_generation, leaseMs]);
    return result.rowCount === 1;
  }
  async function finish(context, { result, failure } = {}) {
    return transaction(async (client) => {
      const job = (await client.query('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [context.job.id])).rows[0];
      const op = context.operation;
      const terminal = failure && (failure.permanent || context.attempt.attempt_number >= context.limit);
      const retryDelay = failure && !terminal ? Math.max(
        Math.floor(Math.min(3600000, backoffMs * 2 ** Math.min(context.attempt.attempt_number - 1, 30)) * (0.5 + Math.random() * 0.5)),
        Math.min(3600000, Math.max(0, Number(failure.retryAfterMs) || 0)),
      ) : null;
      const updated = await client.query(`UPDATE job_operations SET status=$4,lease_owner=NULL,lease_expires_at=NULL,
        updated_at=clock_timestamp(),last_error=$5,provider_reference=$6,result_metadata=$7,
        next_attempt_at=CASE WHEN $8::double precision IS NULL THEN NULL ELSE clock_timestamp()+($8*interval '1 millisecond') END
        WHERE id=$1 AND lease_owner=$2 AND lease_generation=$3 AND status='in_progress' AND lease_expires_at>clock_timestamp()`,
      [op.id, op.lease_owner, op.lease_generation, failure ? 'failed' : 'succeeded', failure?.message || null, result?.reference || null, result?.metadata || {}, retryDelay]);
      if (!updated.rowCount) return { stale: true };
      await client.query(`UPDATE execution_attempts SET status=$2,finished_at=clock_timestamp(),failure_reason=$3,error_class=$4,error_code=$5,
        duration_ms=GREATEST(0,EXTRACT(EPOCH FROM clock_timestamp()-started_at)*1000)::bigint WHERE id=$1`,
      [context.attempt.id, failure ? 'failed' : 'succeeded', failure?.message || null, failure?.permanent ? 'permanent' : failure ? 'transient' : null, failure?.code || null]);
      if (terminal) await dlq(client, job, context.replay, context.attempt, failure.message, failure.permanent ? 'permanent' : 'transient');
      else await setStatus(client, job, context.replay, failure ? 'retrying' : 'completed', context.replay ? null : context.attempt.id);
      return { terminal: Boolean(terminal), stale: false };
    }, pool());
  }
  return { claim, renew, finish, leaseMs };
}
