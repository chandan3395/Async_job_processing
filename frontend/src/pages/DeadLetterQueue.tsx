import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import { discardDlq, inspectDlq, listDlq, replayDlq, type DlqEntry, type DlqPage } from '../api/dlq';
import { getJobDetails, type JobDetails } from '../api/jobs';
import { getOverview, type Overview } from '../api/workloads';
import { Button, ConfirmDialog, Dropdown, EmptyState, ErrorMessage, Input, Loading, Panel, StatusBadge } from '../components/ui';
import './dlq.css';

function initialScope() {
  try {
    const run = JSON.parse(sessionStorage.getItem('async-job-demo-run-v1') || 'null') as { id?: string } | null;
    return sessionStorage.getItem('async-job-explorer-client-v1') || run?.id || '';
  } catch { return ''; }
}
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
function time(value: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : date.format(d);
}
function badge(status: string) {
  return <StatusBadge tone={status === 'open' || status === 'failed' ? 'failure' : status === 'replayed' || status === 'succeeded' ? 'success' : 'neutral'}>{status}</StatusBadge>;
}

function QueueData({ client }: { client: string }) {
  const [status, setStatus] = useState('open');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState<DlqPage | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [entry, setEntry] = useState<DlqEntry | null>(null);
  const [job, setJob] = useState<JobDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const [revision, refresh] = useState(0);
  const [action, setAction] = useState<'replay' | 'discard' | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const replayKeys = useRef(new Map<string, string>());
  const [result, setResult] = useState('');
  const [actionError, setActionError] = useState('');
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setError(''); setPage(null);
    listDlq(client, status, type, cursor, abort.signal).then(p => {
      if (!abort.signal.aborted) { setPage(p); setSelected(old => p.entries.some(e => e.dlqId === old) ? old : p.entries[0]?.dlqId || null); }
    }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load DLQ.'); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    setSummaryError('');
    getOverview(client, abort.signal).then(o => { if (!abort.signal.aborted) setOverview(o); })
      .catch(e => { if (!abort.signal.aborted) { setOverview(null); setSummaryError(e instanceof Error ? e.message : 'Summary unavailable.'); } });
    return () => abort.abort();
  }, [client, status, type, cursor, revision]);

  useEffect(() => {
    const abort = new AbortController();
    setEntry(null); setJob(null); setDetailError('');
    if (!selected) { setDetailLoading(false); return () => abort.abort(); }
    setDetailLoading(true);
    inspectDlq(client, selected, abort.signal).then(async record => {
      if (abort.signal.aborted) return;
      setEntry(record);
      try {
        const details = await getJobDetails(client, record.jobId, abort.signal);
        if (!abort.signal.aborted) setJob(details);
      } catch (e) { if (!abort.signal.aborted) setDetailError(e instanceof Error ? e.message : 'Job details unavailable.'); }
    }).catch(e => { if (!abort.signal.aborted) setDetailError(e instanceof Error ? e.message : 'Record unavailable.'); })
      .finally(() => { if (!abort.signal.aborted) setDetailLoading(false); });
    return () => abort.abort();
  }, [client, selected, revision]);

  function reset() { setCursors([null]); setSelected(null); setActionError(''); }
  async function confirm() {
    if (!action || !entry || busyRef.current || entry.status !== 'open') return;
    busyRef.current = true; setBusy(true); setActionError(''); setResult('');
    try {
      if (action === 'replay') {
        let key = replayKeys.current.get(entry.dlqId);
        if (!key) { key = crypto.randomUUID(); replayKeys.current.set(entry.dlqId, key); }
        const response = await replayDlq(client, entry.dlqId, key);
        setResult('Replay accepted: ' + JSON.stringify(response));
      } else {
        const response = await discardDlq(client, entry.dlqId);
        setResult('Discard confirmed: ' + JSON.stringify(response));
      }
      setAction(null); refresh(r => r + 1);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Action failed. Refresh to check the record before retrying.');
      setAction(null); refresh(r => r + 1);
    } finally { busyRef.current = false; setBusy(false); }
  }
  const rows = page?.entries.filter(e => !search.trim() || (e.dlqId + ' ' + e.jobId).toLowerCase().includes(search.trim().toLowerCase()));
  const counts = overview?.dlq;
  const attempts = job?.attempts.filter(a => a.replay_id === entry?.replayId);
  return <>
    {summaryError && <ErrorMessage message={'Summary: ' + summaryError} />}
    <div className="dlq-metrics">{[
      ['Total DLQ', counts ? counts.open + counts.replayed + counts.discarded : undefined],
      ['Open', counts?.open], ['Replayed', counts?.replayed], ['Discarded', counts?.discarded],
    ].map(([title, value]) => <Panel className="dlq-metric" key={title}><TriangleAlert size={21} /><div><span>{title}</span><strong>{typeof value === 'number' ? value.toLocaleString() : '—'}</strong></div></Panel>)}</div>
    <p className="dlq-note">Counts are scoped to the selected client.</p>
    {result && <div className="dlq-result" role="status">{result}</div>}
    {actionError && <ErrorMessage message={actionError} />}
    <div className="dlq-columns">
      <Panel className="dlq-list">
        <h2><TriangleAlert size={19} /> DLQ Jobs</h2>
        <div className="dlq-filters">
          <Dropdown id="dlq-type" label="Job type" value={type} onChange={e => { setType(e.target.value); reset(); }}>
            <option value="">All types</option>{['email','report','webhook'].map(t => <option key={t} value={t}>{t}</option>)}
          </Dropdown>
          <Dropdown id="dlq-status" label="Status" value={status} onChange={e => { setStatus(e.target.value); reset(); }}>
            <option value="">All statuses</option>{['open','replayed','discarded'].map(t => <option key={t} value={t}>{t}</option>)}
          </Dropdown>
          <Input id="dlq-search" label="Search this page" placeholder="Job or DLQ ID" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {error && <ErrorMessage message={error} />}
        {loading && <Loading label="Loading DLQ records" />}
        {!loading && rows?.length === 0 && <EmptyState title="No matching records" />}
        {!!rows?.length && <div className="table-scroll"><table className="dlq-table">
          <thead><tr><th>DLQ / Job ID</th><th>Type</th><th>Failure</th><th>Attempts</th><th>Moved</th><th>Status</th></tr></thead>
          <tbody>{rows.map(r => <tr key={r.dlqId} className={selected === r.dlqId ? 'chosen' : ''}>
            <td><button type="button" onClick={() => { setSelected(r.dlqId); setActionError(''); setResult(''); }} title={r.dlqId}>{r.dlqId.slice(0, 8)}…</button><small title={r.jobId}>{r.jobId.slice(0, 8)}…</small></td>
            <td>{r.type}</td><td>{r.failureReason}</td><td>{r.totalAttempts}</td><td>{time(r.movedAt)}</td><td>{badge(r.status)}</td>
          </tr>)}</tbody>
        </table></div>}
        <div className="dlq-paging"><span>Page {cursors.length}</span>
          <Button variant="secondary" disabled={loading || cursors.length === 1} onClick={() => { setCursors(c => c.slice(0,-1)); setSelected(null); }}><ChevronLeft size={15} /> Previous</Button>
          <Button variant="secondary" disabled={loading || !page?.pagination.nextCursor} onClick={() => { const next = page?.pagination.nextCursor; if (next) { setCursors(c => [...c,next]); setSelected(null); } }}>Next <ChevronRight size={15} /></Button>
        </div>
      </Panel>
      <Panel className="dlq-detail">
        <h2><TriangleAlert size={19} /> DLQ Job Details {entry && badge(entry.status)}</h2>
        {!selected && <EmptyState title="Select a record" />}
        {detailLoading && <Loading label="Loading record details" />}
        {detailError && <ErrorMessage message={detailError} />}
        {entry && <>
          <dl>{[
            ['DLQ ID', entry.dlqId], ['Original job ID', entry.jobId], ['Type', entry.type],
            ['Moved to DLQ', time(entry.movedAt)], ['Failure reason', entry.failureReason],
            ['Error class', entry.errorClass], ['Total attempts', String(entry.totalAttempts)],
            ...(entry.resolvedAt ? [['Resolved', time(entry.resolvedAt)]] : []),
            ...(entry.discardReason ? [['Discard reason', entry.discardReason]] : []),
          ].map(([k,v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          {job && <><h3>Attempt history</h3>
            {attempts?.length ? attempts.map(a => <article className="dlq-record" key={a.id}>
              <strong>Attempt {a.attempt_number}</strong> {badge(a.status)}
              <p>{time(a.started_at)} · {a.queue_name}</p>
              {a.failure_reason && <p>{a.error_class}: {a.failure_reason}</p>}
            </article>) : <p className="dlq-note">No matching attempts in the returned history.</p>}
            <h3>Operations</h3>
            {job.operations.filter(o => o.replay_id === entry.replayId).map(o => <article className="dlq-record" key={o.id}>
              <strong>{o.provider}</strong> {badge(o.status)}<p>Reference: {o.provider_reference || '—'}</p>
              {o.next_attempt_at && <p>Next attempt: {time(o.next_attempt_at)}</p>}
              {o.last_error && <p>{o.last_error}</p>}
            </article>)}
          </>}
          <div className="dlq-actions">
            <Button disabled={busy || !entry.replayAvailable} onClick={() => setAction('replay')}><RotateCcw size={16} /> Replay</Button>
            <Button variant="danger" disabled={busy || entry.status !== 'open'} onClick={() => setAction('discard')}><Trash2 size={16} /> Discard</Button>
          </div>
        </>}
      </Panel>
    </div>
    <ConfirmDialog open={!!action} title={action === 'replay' ? 'Replay this job?' : 'Discard this record?'}
      onCancel={() => { if (!busyRef.current) setAction(null); }} onConfirm={() => void confirm()}>
      {action === 'replay' ? 'A new run will be scheduled through the outbox.' : 'This marks the open DLQ record as discarded.'}
    </ConfirmDialog>
  </>;
}

export function DeadLetterQueue() {
  const [client, setClient] = useState(initialScope);
  const [draft, setDraft] = useState(client);
  const [revision, refresh] = useState(0);
  return <div className="dlq-page">
    <div className="dlq-toolbar"><form onSubmit={e => { e.preventDefault(); if (draft.trim()) setClient(draft.trim()); }}>
      <Input id="dlq-client" label="Client scope" value={draft} maxLength={64} required onChange={e => setDraft(e.target.value)} />
      <Button type="submit" variant="secondary">Apply</Button>
    </form><Button variant="secondary" disabled={!client} onClick={() => refresh(r => r + 1)}><RefreshCw size={16} /> Refresh</Button></div>
    {client ? <QueueData key={client + ':' + revision} client={client} /> : <Panel><EmptyState title="Choose a client scope">Use the client ID from the original submission.</EmptyState></Panel>}
  </div>;
}
