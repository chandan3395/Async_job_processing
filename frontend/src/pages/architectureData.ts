export const components = {
  client: {
    title: 'Client',
    description: 'Submits a job with a client scope and idempotency key. Repeating the same request key and payload returns the existing job.',
  },
  api: {
    title: 'Express API',
    description: 'Validates submissions and writes the job, idempotency record, initial status history and outbox event in one PostgreSQL transaction.',
  },
  database: {
    title: 'PostgreSQL',
    description: 'The durable source of truth for jobs, attempts, operations, status history, replays and dead-letter records. Redis queue state is operational.',
  },
  outbox: {
    title: 'Transactional outbox',
    description: 'An event is stored in the same transaction as the job. This lets the API accept work while Redis is unavailable.',
  },
  publisher: {
    title: 'Outbox publisher',
    description: 'Claims due events with a time-limited lease, publishes to BullMQ outside the database transaction, then records publication. Failed publication is retried.',
  },
  queue: {
    title: 'Redis / BullMQ',
    description: 'The email, report and webhook queues deliver work to their workers and manage delays and retries. Stable event job IDs help deduplicate publication while queue records exist.',
  },
  workers: {
    title: 'Workers',
    description: 'Independent email, report and webhook workers claim durable execution attempts, call the selected provider and record the outcome in PostgreSQL.',
  },
  leases: {
    title: 'Operation leases & fencing',
    description: 'A worker claims an operation lease and renews it while working. Owner and generation checks prevent stale workers from recording newer state. A lease cannot stop an already-running provider call.',
  },
  provider: {
    title: 'Simulated providers',
    description: 'In demo simulation mode, email, report and webhook adapters return synthetic results or controlled failures without external delivery. Other configurations can use real providers.',
  },
  success: {
    title: 'Successful completion',
    description: 'The worker records the successful attempt and operation and updates the original job to completed. Replay outcomes are tracked separately.',
  },
  retry: {
    title: 'Retry & backoff',
    description: 'A retryable failure records the attempt and a next-attempt time. BullMQ retries with exponential backoff and jitter, subject to the attempt budget.',
  },
  dlq: {
    title: 'Dead Letter Queue',
    description: 'A permanent failure or exhausted attempt budget creates a durable DLQ entry. A replay creates a separate run and outbox event; it does not reset the original job.',
  },
  replay: {
    title: 'Replay',
    description: 'An open DLQ entry can be replayed within configured limits. The new run has its own attempts and provider idempotency key, and is scheduled through the outbox.',
  },
} as const;

export type ComponentId = keyof typeof components;

export const steps: { title: string; text: string; component: ComponentId }[] = [
  { title: 'API request', text: 'Submit a validated job with an idempotency key.', component: 'api' },
  { title: 'Persist', text: 'Store the job and outbox event in one transaction.', component: 'database' },
  { title: 'Publish', text: 'The publisher claims the event and enqueues it.', component: 'publisher' },
  { title: 'Queue', text: 'BullMQ manages delivery, delays and retry scheduling.', component: 'queue' },
  { title: 'Process', text: 'A worker claims the operation and calls its provider.', component: 'workers' },
  { title: 'Record outcome', text: 'Save success, schedule a retry or move terminal failures to the DLQ.', component: 'success' },
];

export const features: ComponentId[] = ['api', 'outbox', 'retry', 'dlq', 'leases', 'provider'];
