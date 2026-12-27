import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2, ChevronLeft, ChevronRight, Clock3, Layers3, ListFilter,
  Play, RefreshCw, Search, TriangleAlert, XCircle,
} from 'lucide-react';
import { getJobDetails, getJobs, jobStatuses, type JobDetails } from '../api/jobs';
import { isJobId, type JobFilters } from '../api/jobQuery';
import { getOverview } from '../api/workloads';
import { Button, Dropdown, EmptyState, ErrorMessage, Input, Loading, Panel, StatusBadge } from '../components/ui';
import './job-explorer.css';

const scopeKey = 'async-job-explorer-client-v1';
function initialScope() {
  try {
    const saved = sessionStorage.getItem(scopeKey);
    const run = JSON.parse(sessionStorage.getItem('async-job-demo-run-v1') || 'null') as { id?: string } | null;
    return saved || (typeof run?.id === 'string' ? run.id : '');
  } catch { return ''; }
}

function useResource<T>(key: string, revision: number, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null; loading: boolean }>({
    key: '', data: null, error: null, loading: true,
  });
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    setState(previous => ({ key, data: previous.key === key ? previous.data : null, error: null, loading: true }));
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ key, data, error: null, loading: false });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState(previous => ({
        key, data: previous.key === key ? previous.data : null, loading: false,
        error: error instanceof Error ? error.message : 'Request failed.',
      }));
    });
    return () => controller.abort();
  }, [key, revision, load]);
  return state.key === key && key ? state : { data: null, error: null, loading: !!key };
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function time(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}
function duration(value: number | string | null | undefined) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const ms = Number(value);
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s';
}
function shortTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : shortDateFormat.format(date);
}
function label(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }
function Badge({ status }: { status: string }) {
  const tone = ['completed', 'succeeded'].includes(status) ? 'success'
    : ['failed'].includes(status) ? 'failure'
    : ['processing', 'retrying', 'in_progress'].includes(status) ? 'warning'
    : ['queued', 'scheduled', 'pending'].includes(status) ? 'accent' : 'neutral';
  return <StatusBadge tone={tone}>{label(status.replaceAll('_', ' '))}</StatusBadge>;
}

function JobDetail({ details }: { details: JobDetails }) {
  const [tab, setTab] = useState<'attempts' | 'history' | 'operations'>('attempts');
  return <>
    <div className="explorer-detail-top">
      <div className="explorer-heading"><Layers3 size={20} /><h2>Job Details</h2><Badge status={details.status} /></div>
      <div className="explorer-job-id"><span>Job ID</span><strong>{details.jobId}</strong></div>
      <dl className="explorer-facts">
        <div><dt>Type</dt><dd>{label(details.type)}</dd></div>
        <div><dt>Priority</dt><dd>{details.priority}</dd></div>
        <div><dt>Attempt limit</dt><dd>{details.maxAttempts}</dd></div>
        <div><dt>Created</dt><dd>{time(details.createdAt)}</dd></div>
        <div><dt>Updated</dt><dd>{time(details.updatedAt)}</dd></div>
        <div><dt>Scheduled</dt><dd>{time(details.scheduledAt)}</dd></div>
        <div><dt>Started</dt><dd>{time(details.startedAt)}</dd></div>
        <div><dt>Completed</dt><dd>{time(details.completedAt)}</dd></div>
        {details.cancelledAt && <div><dt>Cancelled</dt><dd>{time(details.cancelledAt)}</dd></div>}
      </dl>
      <details className="explorer-payload"><summary>Job payload</summary><pre>{JSON.stringify(details.payload, null, 2)}</pre></details>
    </div>
    <div className="explorer-history">
      <div className="explorer-tabs" aria-label="Job detail sections">
        {(['attempts', 'history', 'operations'] as const).map(t => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
          {t === 'history' ? 'Status History' : label(t)} ({details[t].length})
        </button>)}
      </div>
      {tab === 'attempts' && (details.attempts.length ? <div className="explorer-timeline">{details.attempts.map(a =>
        <article className="explorer-record" key={a.id}>
          <div className="explorer-record-title"><strong>Attempt {a.attempt_number}</strong><Badge status={a.status} /><span>{duration(a.duration_ms)}</span></div>
          <p>{a.replay_id ? 'Replay ' + a.replay_id : 'Original run'}</p>
          <dl><dt>Worker</dt><dd>{a.worker_id}</dd><dt>Queue</dt><dd>{a.queue_name}</dd>
            <dt>Started</dt><dd>{time(a.started_at)}</dd><dt>Finished</dt><dd>{time(a.finished_at)}</dd></dl>
          {a.failure_reason && <p className="explorer-failure">{a.error_class ? label(a.error_class) + ' · ' : ''}{a.failure_reason}{a.error_code ? ' (' + a.error_code + ')' : ''}</p>}
        </article>)}</div> : <EmptyState title="No execution attempts yet" />)}
      {tab === 'history' && (details.history.length ? <div className="explorer-timeline">{details.history.map(h =>
        <article className="explorer-record" key={h.id}>
          <div className="explorer-record-title"><strong>{h.from_status ? label(h.from_status) : 'Initial'} → {label(h.to_status)}</strong></div>
          <p>{time(h.created_at)} · {h.source}</p>{h.reason && <p>{h.reason}</p>}
        </article>)}</div> : <EmptyState title="No status history" />)}
      {tab === 'operations' && <>
        {details.operations.length ? <div className="explorer-timeline">{details.operations.map(o =>
          <article className="explorer-record" key={o.id}>
            <div className="explorer-record-title"><strong>{o.provider}</strong><Badge status={o.status} /></div>
            <dl><dt>Run</dt><dd>{o.replay_id || 'Original'}</dd><dt>Provider reference</dt><dd>{o.provider_reference || '—'}</dd>
              <dt>Next attempt</dt><dd>{time(o.next_attempt_at)}</dd><dt>Updated</dt><dd>{time(o.updated_at)}</dd></dl>
            {o.last_error && <p className="explorer-failure">{o.last_error}</p>}
          </article>)}</div> : <EmptyState title="No operations yet" />}
        {details.replays.length > 0 && <div className="explorer-replays"><h3>Replay runs</h3>{details.replays.map(r =>
          <p key={r.id}>{r.id} · {label(r.status)} · limit {r.attempt_limit}</p>)}</div>}
      </>}
      <p className="explorer-note">The API returns up to {details.historyLimit} recent records per section.</p>
    </div>
  </>;
}

function ExplorerData({ client, refresh }: { client: string; refresh: number }) {
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [jobId, setJobId] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const cursor = cursors[cursors.length - 1];
  const filters: JobFilters = { type, status, jobId, cursor };
  const listKey = JSON.stringify([client, type, status, jobId, cursor]);
  const loadList = useCallback((signal: AbortSignal) => getJobs(client, { type, status, jobId, cursor }, signal), [client, type, status, jobId, cursor]);
  const loadOverview = useCallback((signal: AbortSignal) => getOverview(client, signal), [client]);
  const list = useResource(listKey, revision + refresh, loadList);
  const overview = useResource(client, revision + refresh, loadOverview);
  useEffect(() => {
    if (!selected && list.data?.entries.length) setSelected(list.data.entries[0].jobId);
  }, [selected, list.data]);
  const activeId = selected || list.data?.entries[0]?.jobId || null;
  const loadDetails = useCallback((signal: AbortSignal) => getJobDetails(client, activeId!, signal), [client, activeId]);
  const detail = useResource(activeId ? client + '/' + activeId : '', revision + refresh, loadDetails);
  const counts = overview.data?.counts;
  const hasActive = !!counts && counts.queued + counts.scheduled + counts.processing + counts.retrying > 0;
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => { if (!document.hidden) setRevision(r => r + 1); }, 10000);
    return () => clearInterval(timer);
  }, [hasActive]);
  function resetPage() { setCursors([null]); setSelected(null); }
  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const value = search.trim();
    if (value && !isJobId(value)) { setSearchError('Enter a complete job UUID.'); return; }
    setSearchError(null); setJobId(value); resetPage();
  }
  const cards = [
    { title: 'Total jobs', value: overview.data?.total, icon: Layers3, tone: 'purple' },
    { title: 'Completed', value: counts?.completed, icon: CheckCircle2, tone: 'green' },
    { title: 'Failed', value: counts?.failed, icon: XCircle, tone: 'red' },
    { title: 'Queued', value: counts?.queued, icon: ListFilter, tone: 'purple' },
    { title: 'Processing', value: counts?.processing, icon: Play, tone: 'amber' },
    { title: 'Open DLQ', value: overview.data?.dlq.open, icon: TriangleAlert, tone: 'purple' },
  ];
  return <>
    {overview.error && <ErrorMessage message={'Summary: ' + overview.error} />}
    <div className="explorer-metrics">{cards.map(({ title, value, icon: Icon, tone }) =>
      <Panel className="explorer-metric" key={title}><span className={'explorer-metric-icon ' + tone}><Icon size={20} /></span>
        <div><span>{title}</span><strong>{value === undefined ? '—' : value.toLocaleString()}</strong></div>
      </Panel>)}</div>
    <p className="explorer-note">Counts reflect this client scope. Scheduled, retrying and cancelled jobs are included in the total.</p>
    <div className="explorer-columns">
      <Panel className="explorer-list">
        <div className="explorer-heading"><ListFilter size={20} /><h2>Jobs</h2></div>
        <div className="explorer-filters">
          <Dropdown label="Job type" id="explorer-type" value={type} onChange={e => { setType(e.target.value); resetPage(); }}>
            <option value="">All types</option>{['email', 'report', 'webhook'].map(t => <option key={t} value={t}>{label(t)}</option>)}
          </Dropdown>
          <Dropdown label="Status" id="explorer-status" value={status} onChange={e => { setStatus(e.target.value); resetPage(); }}>
            <option value="">All statuses</option>{jobStatuses.map(t => <option key={t} value={t}>{label(t)}</option>)}
          </Dropdown>
          <form onSubmit={submitSearch} className="explorer-search">
            <Input label="Job ID" id="explorer-search" placeholder="Full UUID" value={search} onChange={e => setSearch(e.target.value)} />
            <Button variant="secondary" type="submit" aria-label="Search by job ID"><Search size={17} /></Button>
            {jobId && <button type="button" className="explorer-clear" onClick={() => { setSearch(''); setJobId(''); setSearchError(null); resetPage(); }}>Clear</button>}
          </form>
        </div>
        {searchError && <ErrorMessage message={searchError} />}
        {list.error && <ErrorMessage message={'Jobs: ' + list.error} />}
        {list.loading && !list.data && <Loading label="Loading jobs" />}
        {list.data && !list.data.entries.length && <EmptyState title="No matching jobs">Try another filter or client scope.</EmptyState>}
        {!!list.data?.entries.length && <div className="table-scroll"><table className="explorer-table">
          <thead><tr><th>Job ID</th><th>Type</th><th>Status</th><th>Attempts</th><th>Timestamps</th></tr></thead>
          <tbody>{list.data.entries.map(job => <tr key={job.jobId} className={activeId === job.jobId ? 'is-selected' : ''}>
            <td><button className="explorer-id-button" type="button" title={job.jobId} aria-pressed={activeId === job.jobId}
              onClick={() => setSelected(job.jobId)}>{job.jobId.slice(0, 8)}…</button></td>
            <td>{label(job.type)}</td><td><Badge status={job.status} /></td><td>{job.attempts}/{job.maxAttempts}</td>
            <td><span title={time(job.createdAt)}>{shortTime(job.createdAt)}</span>
              <small title={time(job.updatedAt)}>Updated {shortTime(job.updatedAt)}</small>
              {job.scheduledAt && <small title={time(job.scheduledAt)}>Scheduled {shortTime(job.scheduledAt)}</small>}</td>
          </tr>)}</tbody>
        </table></div>}
        <div className="explorer-pagination">
          <span>Page {cursors.length}{list.data ? ' · ' + list.data.entries.length + ' jobs' : ''}</span>
          <Button variant="secondary" disabled={cursors.length === 1 || list.loading} onClick={() => { setCursors(c => c.slice(0, -1)); setSelected(null); }}><ChevronLeft size={16} /> Previous</Button>
          <Button variant="secondary" disabled={!list.data?.pagination.nextCursor || list.loading} onClick={() => {
            const next = list.data?.pagination.nextCursor; if (next) { setCursors(c => [...c, next]); setSelected(null); }
          }}>Next <ChevronRight size={16} /></Button>
        </div>
      </Panel>
      <Panel className="explorer-detail">
        {!activeId && <EmptyState title="Select a job">Job details will appear here.</EmptyState>}
        {activeId && detail.loading && !detail.data && <Loading label="Loading job details" />}
        {detail.error && <ErrorMessage message={'Job details: ' + detail.error} />}
        {detail.data && <JobDetail key={detail.data.jobId} details={detail.data} />}
      </Panel>
    </div>
    <p className="explorer-note"><Clock3 size={14} /> Refreshes every 10 seconds while this scope has active jobs and the tab is visible.</p>
  </>;
}

export function JobExplorer() {
  const [client, setClient] = useState(initialScope);
  const [draft, setDraft] = useState(client);
  const [revision, setRevision] = useState(0);
  function changeScope(event: React.FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    if (!value || value.length > 64) return;
    try { sessionStorage.setItem(scopeKey, value); } catch { /* Optional storage. */ }
    setClient(value); setRevision(r => r + 1);
  }
  return <div className="job-explorer">
    <div className="explorer-toolbar">
      <form onSubmit={changeScope} className="explorer-scope">
        <Input id="explorer-client" label="Client scope" value={draft} maxLength={64} required placeholder="Enter X-Client-ID" onChange={e => setDraft(e.target.value)} />
        <Button type="submit" variant="secondary">Apply</Button>
      </form>
      <Button variant="secondary" disabled={!client} onClick={() => setRevision(r => r + 1)}><RefreshCw size={16} /> Refresh</Button>
    </div>
    {client ? <ExplorerData key={client} client={client} refresh={revision} /> : <Panel><EmptyState title="Choose a client scope">Enter the client ID used when submitting jobs, or start a workload simulation.</EmptyState></Panel>}
  </div>;
}
