import { getPool } from '../../database/pool.js';
import { queues } from '../../queue/queues.js';
import { getRedis, withDeadline } from '../../queue/redis.js';

export function createMonitoring({ database = getPool, queueManager = queues, redis = getRedis } = {}) {
  return async function overview(clientId) {
    const db = typeof database === 'function' ? database() : database;
    const [states, dlq, duration, recent, queueHealth] = await Promise.all([
      db.query('SELECT status,count(*)::int AS n FROM jobs WHERE client_id=$1 GROUP BY status', [clientId]),
      db.query('SELECT d.status,count(*)::int AS n FROM dlq_entries d JOIN jobs j ON j.id=d.job_id WHERE j.client_id=$1 GROUP BY d.status', [clientId]),
      db.query(`SELECT avg(a.duration_ms)::float AS average_ms FROM execution_attempts a JOIN jobs j ON j.id=a.job_id
        WHERE j.client_id=$1 AND a.replay_id IS NULL AND a.finished_at > clock_timestamp()-interval '1 minute'`, [clientId]),
      db.query(`SELECT count(*)::int AS finished, count(*) FILTER(WHERE status='completed')::int AS succeeded
        FROM jobs WHERE client_id=$1 AND status IN ('completed','failed') AND completed_at > clock_timestamp()-interval '1 minute'`, [clientId]),
      queueManager.health(),
    ]);
    const counts = Object.fromEntries(['queued','scheduled','processing','retrying','completed','failed','cancelled'].map(s => [s,0]));
    for (const row of states.rows) counts[row.status] = row.n;
    const dlqCounts = { open: 0, replayed: 0, discarded: 0 };
    for (const row of dlq.rows) dlqCounts[row.status] = row.n;
    const workers = { email: 0, report: 0, webhook: 0 };
    let heartbeatAvailable = true;
    try {
      await withDeadline(async () => {
        const client = redis();
        let cursor = '0';
        do {
          const [next, keys] = await client.scan(cursor, 'MATCH', `${process.env.QUEUE_PREFIX || 'bull'}:app:heartbeat:*`, 'COUNT', 100);
          cursor = next;
          for (const key of keys) {
            const raw = await client.get(key);
            if (raw) { const value = JSON.parse(raw); if (Object.hasOwn(workers, value.type)) workers[value.type]++; }
          }
        } while (cursor !== '0');
      }, 3000);
    } catch { heartbeatAvailable = false; }
    const { finished, succeeded } = recent.rows[0];
    return { total: Object.values(counts).reduce((a,b) => a+b, 0), counts, dlq: dlqCounts,
      lastMinute: { finished, succeeded, throughputPerMinute: finished,
        successRate: finished ? succeeded / finished : null, failureRate: finished ? (finished - succeeded) / finished : null,
        averageAttemptMs: duration.rows[0].average_ms },
      queues: queueHealth, workers: { available: heartbeatAvailable, counts: heartbeatAvailable ? workers : null },
      queueScope: 'global' };
  };
}
