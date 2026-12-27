import { createHash } from 'node:crypto';
import { AppError } from '../../shared/errors.js';

const invalid = (message) => { throw new AppError(400, 'INVALID_REQUEST', message); };
export function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function text(value, name, max = 128) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid(`${name} must be a nonempty string of at most ${max} characters`);
  return value;
}
export function uuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) invalid('Invalid identifier');
  return value;
}
export function futureTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) invalid('scheduledAt must be an ISO timestamp with timezone');
  if (Date.parse(value) <= Date.now()) invalid('scheduledAt must be in the future');
  return new Date(value).toISOString();
}
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const fingerprint = (value) => createHash('sha256').update(canonical(value)).digest('hex');

export function validateSubmission(body, env = process.env) {
  if (!object(body)) invalid('Request must be a JSON object');
  if (Object.keys(body).some((key) => !['type', 'payload', 'priority', 'scheduledAt', 'simulation'].includes(key))) invalid('Unknown request field');
  if (body.simulation !== undefined && (env.DEMO_SIMULATION !== 'true' || !['success','retry','permanent'].includes(body.simulation))) invalid('Invalid simulation scenario');
  const type = typeof body.type === 'string' ? body.type.toLowerCase() : '';
  if (!['email', 'report', 'webhook'].includes(type)) invalid('type must be email, report or webhook');
  if (!object(body.payload)) invalid('payload must be an object');
  const payload = body.payload;
  if (type === 'email') {
    text(payload.to, 'payload.to', 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.to)) invalid('Invalid recipient');
    text(payload.subject, 'payload.subject', 998); text(payload.text, 'payload.text', 100000);
    if (Object.keys(payload).some((k) => !['to', 'subject', 'text'].includes(k))) invalid('Unknown email payload field');
  } else if (type === 'report') {
    if (!Array.isArray(payload.rows) || payload.rows.length > 10000 || payload.rows.some((row) => !object(row) || Object.values(row).some((v) => v !== null && !['string', 'number', 'boolean'].includes(typeof v)))) invalid('Report rows must be at most 10000 flat objects');
    if (Object.keys(payload).some((k) => k !== 'rows')) invalid('Unknown report payload field');
  } else {
    text(payload.url, 'payload.url', 2048);
    let url;
    try { url = new URL(payload.url); } catch { invalid('Invalid webhook URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) invalid('Invalid webhook URL');
    if (!object(payload.body)) invalid('Webhook body must be an object');
    if (Object.keys(payload).some((k) => !['url', 'body'].includes(k))) invalid('Unknown webhook payload field');
  }
  const priority = body.priority ?? 5;
  if (!Number.isInteger(priority) || priority < 1 || priority > 10) invalid('priority must be between 1 and 10');
  // Validate syntax now, but future eligibility only when creating a new job.
  // An identical idempotent retry must still work after its original schedule passes.
  let scheduledAt = null;
  if (body.scheduledAt !== undefined && body.scheduledAt !== null) {
    if (typeof body.scheduledAt !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(body.scheduledAt) || !Number.isFinite(Date.parse(body.scheduledAt))) invalid('Invalid scheduledAt');
    scheduledAt = new Date(body.scheduledAt).toISOString();
  }
  return { type, payload: env.DEMO_SIMULATION === 'true' ? { ...payload, _simulation: body.simulation || 'success' } : payload, priority, scheduledAt };
}
