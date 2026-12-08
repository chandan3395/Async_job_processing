import { tlsOptions } from '../shared/tls.js';

function integer(env, name, fallback, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

export function redisConfig(role = 'producer', env = process.env) {
  if (!['producer', 'worker'].includes(role)) throw new Error('Unknown Redis connection role');
  const tls = tlsOptions('REDIS', env);
  return {
    host: env.REDIS_HOST || 'localhost',
    port: integer(env, 'REDIS_PORT', 6379, 1, 65535),
    db: integer(env, 'REDIS_DB', 0, 0),
    username: env.REDIS_USERNAME || undefined,
    password: env.REDIS_PASSWORD || undefined,
    ...(tls ? { tls } : {}),
    connectTimeout: integer(env, 'REDIS_CONNECT_TIMEOUT_MS', 5000),
    lazyConnect: true,
    enableReadyCheck: true,
    enableOfflineQueue: true,
    maxRetriesPerRequest: role === 'worker' ? null : integer(env, 'REDIS_PRODUCER_MAX_RETRIES', 1, 0),
    retryStrategy: (attempt) => Math.min(100 * attempt, 2000),
    // No commandTimeout, socketTimeout or keyPrefix: blocking BullMQ operations
    // must not be interrupted, and BullMQ owns its own key prefix.
  };
}

export function redisHealthTimeout(env = process.env) {
  return integer(env, 'REDIS_HEALTH_TIMEOUT_MS', 3000);
}

export function redisShutdownTimeout(env = process.env) {
  return integer(env, 'REDIS_SHUTDOWN_TIMEOUT_MS', 5000);
}
