import { tlsOptions } from '../shared/tls.js';

function positiveInteger(env, name, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}`);
  }
  return value;
}

export function databaseConfig(env = process.env) {
  for (const name of ['POSTGRES_DB', 'POSTGRES_USER', 'POSTGRES_PASSWORD']) {
    if (!env[name]) throw new Error(`${name} is required`);
  }
  return {
    ssl: tlsOptions('POSTGRES', env) || false,
    host: env.POSTGRES_HOST || 'localhost',
    port: positiveInteger(env, 'POSTGRES_PORT', 5432, 65535),
    database: env.POSTGRES_DB,
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    max: positiveInteger(env, 'POSTGRES_POOL_MAX', 10),
    idleTimeoutMillis: positiveInteger(env, 'POSTGRES_IDLE_TIMEOUT_MS', 30000),
    connectionTimeoutMillis: positiveInteger(env, 'POSTGRES_CONNECTION_TIMEOUT_MS', 5000),
    statement_timeout: positiveInteger(env, 'POSTGRES_STATEMENT_TIMEOUT_MS', 30000),
  };
}
