import Redis from 'ioredis';
import { redisConfig, redisShutdownTimeout } from './redis-config.js';

export async function withDeadline(operation, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis operation deadline exceeded')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Dependency injection keeps lifecycle tests independent of a Redis server.
export function createRedisManager({ createClient = (options) => new Redis(options), env = process.env, logger = console } = {}) {
  const clients = new Set();
  let producer;
  let closing;

  function createConnection(role = 'producer') {
    if (closing) throw new Error('Redis connections are closing');
    const client = createClient(redisConfig(role, env));
    // Never log raw driver errors, connection URLs, usernames or passwords.
    client.on('error', () => logger.error(`Redis ${role} connection error; reconnecting when possible.`));
    clients.add(client);
    return client;
  }

  function getProducer() {
    if (closing) throw new Error('Redis connections are closing');
    if (!producer || producer.status === 'end') producer = createConnection('producer');
    return producer;
  }

  async function release(client, { force = false } = {}) {
    try {
      if (!force && client.status === 'ready') {
        await withDeadline(() => client.quit(), redisShutdownTimeout(env));
      }
    } catch {
      logger.warn('Redis graceful close failed or timed out; disconnecting.');
    } finally {
      client.disconnect(); // Stops reconnects, including offline/blocked connections.
      clients.delete(client);
      if (producer === client) producer = undefined;
    }
  }

  function close() {
    if (!closing) {
      closing = Promise.allSettled([...clients].map(release)).then((results) => {
        if (results.some((result) => result.status === 'rejected')) {
          throw new Error('Redis connection cleanup failed');
        }
      }).finally(() => { closing = undefined; });
    }
    return closing;
  }

  return { createConnection, getProducer, release, close };
}

export const redisManager = createRedisManager();
export const getRedis = () => redisManager.getProducer();
export const createRedisConnection = (role) => redisManager.createConnection(role);
export const closeRedis = () => redisManager.close();
