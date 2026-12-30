import express from 'express';
import cors from 'cors';
import { createJobService } from '../modules/jobs/service.js';
import { validateSubmission, text, uuid } from '../modules/jobs/validation.js';
import { AppError } from '../shared/errors.js';
import { checkDatabase } from '../database/health.js';
import { createManagement } from '../modules/jobs/management.js';
import { createMonitoring } from '../modules/jobs/monitoring.js';

export function createApp({ jobs = createJobService(), management = createManagement(), databaseHealth = checkDatabase, monitoring = createMonitoring(), env = process.env } = {}) {
const app = express();
app.disable('x-powered-by');
const allowedOrigins = new Set((env.CORS_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean));
app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.has(origin));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Accept', 'Content-Type', 'X-Client-ID', 'Idempotency-Key'],
  credentials: false,
}));
app.use(express.json({ limit: '256kb' }));

// Liveness only: database and queue connectivity are deferred.
app.get(['/health', '/health/live'], (_request, response) => {
  response.json({ status: 'ok' });
});
app.get('/health/ready', async (_req, res) => {
  try { await databaseHealth(); res.json({ status: 'ready', postgres: 'ok' }); }
  catch { res.status(503).json({ status: 'not_ready', postgres: 'unavailable' }); }
});
app.post('/api/v1/jobs', async (req, res) => {
  if (!req.is('application/json')) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json');
  const client = text(req.get('X-Client-ID'), 'X-Client-ID', 64);
  const key = text(req.get('Idempotency-Key'), 'Idempotency-Key', 128);
  const result = await jobs.submit(client, key, validateSubmission(req.body));
  res.status(result.created ? 202 : 200).json({ success: true, data: result.job });
});
app.get('/api/v1/jobs/:jobId', async (req, res) => {
  const job = await jobs.get(text(req.get('X-Client-ID'), 'X-Client-ID', 64), uuid(req.params.jobId));
  res.json({ success: true, data: job });
});
const scope = (req) => text(req.get('X-Client-ID'), 'X-Client-ID', 64);
app.get('/api/v1/jobs', async (req, res) => res.json({ success: true, data: await jobs.list(scope(req), req.query) }));
app.get('/api/v1/jobs/:jobId/details', async (req, res) => res.json({ success: true, data: await jobs.details(scope(req), uuid(req.params.jobId)) }));
app.get('/api/v1/monitoring/overview', async (req, res) => res.json({ success: true, data: await monitoring(scope(req)) }));
for (const [method, path, action] of [
  ['post', '/api/v1/jobs/:jobId/cancel', (req) => management.cancel(scope(req), uuid(req.params.jobId))],
  ['patch', '/api/v1/jobs/:jobId/schedule', (req) => management.reschedule(scope(req), uuid(req.params.jobId), req.body)],
  ['get', '/api/v1/dlq', (req) => management.list(scope(req), req.query)],
  ['get', '/api/v1/dlq/:dlqId', (req) => management.inspect(scope(req), uuid(req.params.dlqId))],
  ['post', '/api/v1/dlq/:dlqId/discard', (req) => management.discard(scope(req), uuid(req.params.dlqId), req.body)],
]) app[method](path, async (req, res) => { res.json({ success: true, data: await action(req) }); });
app.post('/api/v1/dlq/:dlqId/replay', async (req, res) => {
  const result = await management.replay(scope(req), uuid(req.params.dlqId), text(req.get('Idempotency-Key'), 'Idempotency-Key', 128), req.body);
  res.status(result.created ? 202 : 200).json({ success: true, data: result.replay });
});
app.use((error, _req, res, _next) => {
  if (error instanceof AppError) return res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
  if (error.type === 'entity.too.large') return res.status(413).json({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload exceeds 256kb' } });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ success: false, error: { code: 'INVALID_JSON', message: 'Invalid JSON' } });
  const unavailable = /^(08|53|57P)/.test(error.code || '') || ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET'].includes(error.code) || /connection|timeout/i.test(error.message || '');
  res.status(unavailable ? 503 : 500).json({ success: false, error: { code: unavailable ? 'DATABASE_UNAVAILABLE' : 'INTERNAL_ERROR', message: unavailable ? 'Database unavailable' : 'Request failed' } });
});
return app;
}

export default createApp();
