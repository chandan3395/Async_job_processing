import { checkDatabase } from './health.js';
import { closePool } from './pool.js';
import { databaseErrorCode } from './errors.js';

try {
  await checkDatabase();
  console.log('PostgreSQL connectivity check passed (SELECT 1).');
} catch (error) {
  console.error(`PostgreSQL connectivity check failed (${databaseErrorCode(error)}). Check configuration and database availability.`);
  process.exitCode = 1;
} finally {
  await closePool();
}
