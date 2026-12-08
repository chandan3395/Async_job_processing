import { getPool } from '../database/pool.js';
import { transaction } from '../database/transaction.js';
import { queues } from '../queue/queues.js';

// Explicit operator recovery, not a second scheduler. Dry-run is the default.
export async function reconcile({ database = getPool(), queueManager = queues, apply = false, limit = 100 } = {}) {
  const candidates = (await database.query(`SELECT e.*,j.job_type,j.schedule_version FROM outbox_events e JOIN jobs j ON j.id=e.job_id
    LEFT JOIN job_replays r ON r.id::text=e.event_payload->>'replayId'
    WHERE e.status='published' AND e.event_type IN ('job.submit','job.reschedule','job.replay')
    AND ((r.id IS NULL AND j.status IN ('queued','scheduled','processing','retrying') AND COALESCE((e.event_payload->>'scheduleVersion')::int,0)=j.schedule_version)
      OR r.status IN ('pending','processing'))
    ORDER BY e.created_at LIMIT $1`, [limit])).rows;
  const results = [];
  for (const event of candidates) {
    const queueJob = await queueManager.get(event.job_type).getJob(`event-${event.id}`);
    const state = queueJob ? await queueJob.getState() : 'missing';
    if (!['missing', 'failed', 'completed', 'unknown'].includes(state)) continue;
    const replayId = event.event_payload.replayId || null;
    let eligible = false;
    // Recheck state under the same lock as claims and management operations.
    await transaction(async (client) => {
      const job = (await client.query('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [event.job_id])).rows[0];
      const replay = replayId ? (await client.query('SELECT * FROM job_replays WHERE id=$1 FOR UPDATE', [replayId])).rows[0] : null;
      if (['completed', 'failed', 'cancelled'].includes(replay ? replay.status : job.status)) return;
      if (!replay && job.schedule_version !== event.schedule_version) return;
      const active = (await client.query(`SELECT 1 FROM job_operations WHERE job_id=$1 AND replay_id IS NOT DISTINCT FROM $2::uuid
        AND status='in_progress' AND lease_expires_at>clock_timestamp()`, [job.id, replayId])).rowCount;
      if (active) return;
      eligible = true;
      // Removal is deliberately outside this transaction; only mark missing entries here.
      if (apply && state === 'missing') {
        await client.query("UPDATE outbox_events SET status='pending',published_at=NULL,next_attempt_at=clock_timestamp() WHERE id=$1 AND status='published'", [event.id]);
      }
    }, database);
    if (!eligible) continue;
    if (apply && state !== 'missing') {
      // A terminal BullMQ record can hide unfinished durable work. Remove it, then
      // a later pass safely rechecks DB state before resetting the outbox event.
      await queueManager.remove(event.job_type, `event-${event.id}`);
    }
    results.push({ eventId: event.id, jobId: event.job_id, queueState: state, action: apply ? state === 'missing' ? 'publication_requested' : 'terminal_queue_record_removed_rerun' : 'recovery_candidate' });
  }
  return results;
}
