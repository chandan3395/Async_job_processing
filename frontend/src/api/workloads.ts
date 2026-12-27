import { apiRequest } from './client';

export type JobType = 'email' | 'report' | 'webhook';
export type Scenario = 'success' | 'retry' | 'permanent';
export interface JobSummary { jobId: string; status: string }
export interface Overview {
  total: number;
  counts: Record<'queued' | 'scheduled' | 'processing' | 'retrying' | 'completed' | 'failed' | 'cancelled', number>;
  dlq: { open: number; replayed: number; discarded: number };
  lastMinute: { finished: number; succeeded: number; throughputPerMinute: number; successRate: number | null; failureRate: number | null; averageAttemptMs: number | null };
  queues: Record<JobType, { healthy: boolean; counts?: Record<string, number> }>;
  workers: { available: boolean; counts: Record<JobType, number> | null };
}
export interface JobInput { type: JobType; payload: Record<string, unknown>; simulation: Scenario }
const headers = (client: string) => ({ 'X-Client-ID': client });

export async function submitJob(client: string, key: string, input: JobInput, signal: AbortSignal) {
  const result = await apiRequest<{ data: JobSummary }>('/api/v1/jobs', {
    method: 'POST', headers: { ...headers(client), 'Idempotency-Key': key }, body: JSON.stringify(input), signal,
  });
  return result.data;
}
export async function getOverview(client: string, signal: AbortSignal) {
  const result = await apiRequest<{ data: Overview }>('/api/v1/monitoring/overview', { headers: headers(client), signal });
  return result.data;
}
