import { createPublisher } from './publisher.js';
import { closeInfrastructure } from '../shared/shutdown.js';
import { integer } from '../shared/config.js';
import { setTimeout } from 'node:timers/promises';

const publisher = createPublisher();
let stopping = false;
let shutdownTimer;
const shutdownMs = integer(process.env, 'OUTBOX_SHUTDOWN_MS', 30000);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  if (stopping) return;
  stopping = true;
  shutdownTimer = globalThis.setTimeout(() => {
    console.error('Publisher shutdown deadline reached; publishing leases will expire.');
    process.exit(1);
  }, shutdownMs);
});
console.log('Outbox publisher started');
try {
  while (!stopping) {
    try {
      if (!await publisher.tick()) await setTimeout(integer(process.env, 'OUTBOX_POLL_MS', 500));
    } catch {
      console.error('Outbox database unavailable; retrying.');
      await setTimeout(1000);
    }
  }
} finally {
  try { await closeInfrastructure(); }
  finally { clearTimeout(shutdownTimer); }
}
