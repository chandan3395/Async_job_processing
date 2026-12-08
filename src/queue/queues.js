import { Queue } from 'bullmq';
import { getRedis, withDeadline } from './redis.js';
import { integer } from '../shared/config.js';

export const jobTypes = Object.freeze(['email', 'report', 'webhook']);
export function queueDefaults(env = process.env) {
  return {
    attempts: integer(env, 'JOB_MAX_ATTEMPTS', 3, 1, 100),
    backoff: { type: 'exponential', delay: integer(env, 'JOB_BACKOFF_MS', 1000), jitter: 0.5 },
    removeOnComplete: { age: integer(env, 'QUEUE_COMPLETED_AGE_SECONDS', 86400), count: 10000 },
    removeOnFail: { age: integer(env, 'QUEUE_FAILED_AGE_SECONDS', 604800), count: 10000 },
  };
}

export function createQueueManager({ connection = getRedis, makeQueue = (name, options) => new Queue(name, options), env = process.env, logger = console } = {}) {
  const queues = new Map();
  let closing;
  function get(type) {
    if (!jobTypes.includes(type)) throw new Error('Unsupported job type');
    if (closing) throw new Error('Queues are closing');
    if (!queues.has(type)) {
      const queue = makeQueue(type, { connection: connection(), prefix: env.QUEUE_PREFIX || 'bull', defaultJobOptions: queueDefaults(env) });
      queue.on('error', () => logger.error(`Queue ${type} connection error.`));
      queues.set(type, queue);
    }
    return queues.get(type);
  }
  async function add(type, data, options = {}) {
    if (!jobTypes.includes(type)) throw new Error('Unsupported job type');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Queue data must be an object');
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Queue options must be an object');
    if (typeof options.jobId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(options.jobId) || /^\d+$/.test(options.jobId)) {
      throw new Error('A stable nonnumeric jobId containing letters, digits, hyphens or underscores is required');
    }
    for (const [name, min, max] of [['delay', 0, Number.MAX_SAFE_INTEGER], ['attempts', 1, 100], ['priority', 0, 2097152]]) {
      if (options[name] !== undefined && (!Number.isSafeInteger(options[name]) || options[name] < min || options[name] > max)) throw new Error(`Invalid queue ${name}`);
    }
    return get(type).add(type, data, options);
  }
  async function health() {
    return Object.fromEntries(await Promise.all(jobTypes.map(async (type) => {
      try {
        const queue = get(type);
        const counts = await withDeadline(() => queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'), integer(env, 'REDIS_HEALTH_TIMEOUT_MS', 3000));
        return [type, { healthy: true, counts }];
      } catch { return [type, { healthy: false }]; }
    })));
  }
  async function remove(type, id) {
    const job = await get(type).getJob(id);
    if (!job) return;
    if (await job.getState() === 'active') return; // DB checks arbitrate an active race.
    try { await job.remove(); }
    catch (error) { if (await job.getState() !== 'active') throw error; }
  }
  function close() {
    if (!closing) closing = Promise.allSettled([...queues.values()].map((queue) =>
      withDeadline(() => queue.close(), integer(env, 'REDIS_SHUTDOWN_TIMEOUT_MS', 5000))))
      .then((results) => {
        if (results.some((r) => r.status === 'rejected')) throw new Error('Queue cleanup failed');
      }).finally(() => { queues.clear(); closing = undefined; });
    return closing;
  }
  return { get, add, health, close, remove };
}
export const queues = createQueueManager();
export const getQueue = (type) => queues.get(type);
export const enqueue = (type, data, options) => queues.add(type, data, options);
export const closeQueues = () => queues.close();
