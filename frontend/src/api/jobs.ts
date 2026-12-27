import { apiRequest } from './client';
import type { JobType } from './workloads';
import { jobListPath, type JobFilters } from './jobQuery';

export const jobStatuses = ['queued', 'scheduled', 'processing', 'retrying', 'completed', 'failed', 'cancelled'] as const;
export type JobStatus = typeof jobStatuses[number];
export interface Job {
  jobId: string; type: JobType; status: JobStatus; priority: number;
  scheduledAt: string | null; createdAt: string; updatedAt: string;
  startedAt: string | null; completedAt: string | null; cancelledAt: string | null;
}
export interface ListedJob extends Job { attempts: number; maxAttempts: number; durationMs: number | null }
export interface JobPage {
  entries: ListedJob[];
  pagination: { limit: number; hasMore: boolean; nextCursor: string | null };
}
export interface Attempt {
  id: string; replay_id: string | null; attempt_number: number; worker_id: string; queue_name: string;
  status: 'processing' | 'succeeded' | 'failed'; error_class: string | null; error_code: string | null;
  failure_reason: string | null; duration_ms: number | string | null; started_at: string; finished_at: string | null;
}
export interface HistoryEntry {
  id: string; from_status: JobStatus | null; to_status: JobStatus; source: string;
  attempt_id: string | null; replay_id: string | null; reason: string | null; created_at: string;
}
export interface Operation {
  id: string; replay_id: string | null; operation_type: string; provider: string; status: string;
  provider_reference: string | null; last_error: string | null; next_attempt_at: string | null;
  created_at: string; updated_at: string;
}
export interface Replay {
  id: string; dlq_entry_id: string; status: string; reason: string | null; attempt_limit: number;
  created_at: string; started_at: string | null; completed_at: string | null;
}
export interface JobDetails extends Job {
  payload: Record<string, unknown>; maxAttempts: number; attempts: Attempt[]; history: HistoryEntry[];
  operations: Operation[]; replays: Replay[]; historyLimit: number;
}
export async function getJobs(client: string, filters: JobFilters, signal: AbortSignal) {
  return (await apiRequest<{ data: JobPage }>(jobListPath(filters), { headers: { 'X-Client-ID': client }, signal })).data;
}
export async function getJobDetails(client: string, id: string, signal: AbortSignal) {
  return (await apiRequest<{ data: JobDetails }>('/api/v1/jobs/' + encodeURIComponent(id) + '/details', {
    headers: { 'X-Client-ID': client }, signal,
  })).data;
}
