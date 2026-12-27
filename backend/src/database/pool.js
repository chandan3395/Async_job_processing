import pg from 'pg';
import { databaseConfig } from './config.js';
import { databaseErrorCode } from './errors.js';

let pool;

// One lazy pool per Node.js process. Importing this module opens no connection.
export function getPool() {
  if (!pool) {
    pool = new pg.Pool(databaseConfig());
    pool.on('error', (error) => {
      console.error(`PostgreSQL idle connection error (${databaseErrorCode(error)})`);
    });
  }
  return pool;
}

export function query(text, parameters) {
  return getPool().query(text, parameters);
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}
