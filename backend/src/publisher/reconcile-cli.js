import { reconcile } from './reconcile.js';
import { closeInfrastructure } from '../shared/shutdown.js';

try {
  if (process.argv.slice(2).some((value) => value !== '--apply')) throw new Error('Unsupported argument');
  console.log(JSON.stringify(await reconcile({ apply: process.argv.includes('--apply') }), null, 2));
} catch {
  console.error('Reconciliation failed; check database and Redis availability.'); process.exitCode = 1;
} finally { await closeInfrastructure(); }
