import { getPool } from './pool.js';

export async function checkDatabase(database = getPool()) {
  const result = await database.query('SELECT 1 AS ok');
  if (result.rows[0]?.ok !== 1) throw new Error('Unexpected database health response');
  return { status: 'ok' };
}
