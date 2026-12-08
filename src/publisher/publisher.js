import { randomUUID } from 'node:crypto';
import { getPool } from '../database/pool.js';
import { transaction } from '../database/transaction.js';
import { enqueue, queues } from '../queue/queues.js';
import { integer } from '../shared/config.js';
import { withDeadline } from '../queue/redis.js';

export function createPublisher({ database = getPool, publish = enqueue, remove = (type, id) => queues.remove(type, id), env = process.env } = {}) {
  const pool = () => typeof database === 'function' ? database() : database;
  const leaseMs = integer(env, 'OUTBOX_LEASE_MS', 30000);
  const redisTimeoutMs = integer(env, 'OUTBOX_PUBLISH_TIMEOUT_MS', 5000);
  async function claim() {
    // A fresh token per claim fences an old publication, even in the same process.
    const owner = randomUUID();
    return transaction(async (client) => {
      const row = (await client.query(`SELECT * FROM outbox_events
        WHERE (status IN ('pending','failed') AND next_attempt_at <= clock_timestamp())
          OR (status='publishing' AND locked_until <= clock_timestamp())
        ORDER BY next_attempt_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
      if (!row) return null;
      return (await client.query(`UPDATE outbox_events SET status='publishing',locked_by=$2,
        locked_until=clock_timestamp()+($3*interval '1 millisecond'),attempt_count=attempt_count+1
        WHERE id=$1 RETURNING *`, [row.id, owner, leaseMs])).rows[0];
    }, pool());
  }
  async function tick() {
    const event = await claim();
    if (!event) return false;
    try {
      const job = (await pool().query('SELECT * FROM jobs WHERE id=$1', [event.job_id])).rows[0];
      if (!job) throw new Error('Missing durable job');
      if (!['job.submit', 'job.replay', 'job.reschedule', 'job.cancel'].includes(event.event_type)) throw new Error('Unsupported outbox event');
      if (['job.cancel', 'job.reschedule'].includes(event.event_type)) {
        const older = (await pool().query("SELECT id FROM outbox_events WHERE job_id=$1 AND event_type IN ('job.submit','job.reschedule') AND id<>$2 AND COALESCE((event_payload->>'scheduleVersion')::int,0)<$3", [job.id, event.id, job.schedule_version])).rows;
        for (const row of older) await withDeadline(() => remove(job.job_type, `event-${row.id}`), redisTimeoutMs);
      }
      // Cancelled work is also fenced by the worker's authoritative DB check.
      // No database transaction spans the Redis call.
      if (event.event_type !== 'job.cancel' && (event.event_type === 'job.replay' || (!['cancelled', 'completed', 'failed'].includes(job.status) && (event.event_payload.scheduleVersion || 0) === job.schedule_version))) {
        const replayId = event.event_payload.replayId || null;
        let attempts = job.max_attempts;
        if (replayId) {
          const replay = (await pool().query('SELECT * FROM job_replays WHERE id=$1 AND job_id=$2', [replayId, job.id])).rows[0];
          if (!replay) throw new Error('Missing replay');
          attempts = replay.attempt_limit;
        }
        await withDeadline(() => publish(job.job_type, { jobId: job.id, replayId, scheduleVersion: job.schedule_version }, {
          jobId: `event-${event.id}`, attempts, priority: job.priority,
          delay: replayId ? 0 : Math.max(0, new Date(job.scheduled_at || 0).getTime() - Date.now()),
        }), redisTimeoutMs);
      }
      await pool().query(`UPDATE outbox_events SET status='published',published_at=clock_timestamp(),
        locked_by=NULL,locked_until=NULL,last_error=NULL WHERE id=$1 AND status='publishing'
        AND locked_by=$2 AND locked_until>clock_timestamp()`, [event.id, event.locked_by]);
    } catch {
      const delay = Math.min(60000, 1000 * 2 ** Math.min(event.attempt_count - 1, 6));
      await pool().query(`UPDATE outbox_events SET status='failed',locked_by=NULL,locked_until=NULL,
        last_error='Publication failed; retry scheduled',next_attempt_at=clock_timestamp()+($3*interval '1 millisecond')
        WHERE id=$1 AND status='publishing' AND locked_by=$2 AND locked_until>clock_timestamp()`, [event.id, event.locked_by, delay]);
    }
    return true;
  }
  return { claim, tick };
}
