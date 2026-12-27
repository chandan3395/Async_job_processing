import { apiRequest } from './client';
import type { JobType } from './workloads';

export type DlqStatus = 'open' | 'replayed' | 'discarded';
export interface DlqEntry {
  dlqId: string; jobId: string; replayId: string | null; type: JobType; status: DlqStatus;
  failureReason: string; errorClass: string; totalAttempts: number; finalAttemptId: string;
  movedAt: string; resolvedAt: string | null; discardReason: string | null; replayAvailable?: boolean;
}
export interface DlqPage { entries: DlqEntry[]; pagination: { limit: number; hasMore: boolean; nextCursor: string | null } }
export interface ReplayResult { replayId: string; jobId: string; dlqId: string; status: string; attemptLimit: number; createdAt: string }
const headers = (client: string) => ({ 'X-Client-ID': client });
export async function listDlq(client: string, status: string, type: string, cursor: string | null, signal: AbortSignal) {
  const query = new URLSearchParams({ limit: '20' });
  if (status) query.set('status', status);
  if (type) query.set('jobType', type);
  if (cursor) query.set('cursor', cursor);
  return (await apiRequest<{ data: DlqPage }>('/api/v1/dlq?' + query, { headers: headers(client), signal })).data;
}
export async function inspectDlq(client: string, id: string, signal: AbortSignal) {
  return (await apiRequest<{ data: DlqEntry }>('/api/v1/dlq/' + encodeURIComponent(id), { headers: headers(client), signal })).data;
}
export async function replayDlq(client: string, id: string, key: string) {
  return (await apiRequest<{ data: ReplayResult }>('/api/v1/dlq/' + encodeURIComponent(id) + '/replay', {
    method: 'POST', headers: { ...headers(client), 'Idempotency-Key': key }, body: JSON.stringify({}),
  })).data;
}
export async function discardDlq(client: string, id: string) {
  return (await apiRequest<{ data: DlqEntry }>('/api/v1/dlq/' + encodeURIComponent(id) + '/discard', {
    method: 'POST', headers: headers(client), body: JSON.stringify({}),
  })).data;
}
