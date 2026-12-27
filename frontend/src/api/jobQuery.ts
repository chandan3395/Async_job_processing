export interface JobFilters { type: string; status: string; jobId: string; cursor: string | null }

export function jobListPath(filters: JobFilters) {
  const params = new URLSearchParams({ limit: '20' });
  if (filters.type) params.set('type', filters.type);
  if (filters.status) params.set('status', filters.status);
  if (filters.jobId) params.set('jobId', filters.jobId);
  if (filters.cursor) params.set('cursor', filters.cursor);
  return '/api/v1/jobs?' + params.toString();
}

export const isJobId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
