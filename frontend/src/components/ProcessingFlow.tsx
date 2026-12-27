import { Activity, ArrowRight, Boxes, Database, Globe, Layers3, Server, Users, Waypoints, TriangleAlert, CheckCircle2 } from 'lucide-react';
import type { Overview } from '../api/workloads';
import { Panel } from './ui';

const stages = [
  { name: 'Client', detail: 'Submission', icon: Users },
  { name: 'Express API', detail: 'Validate', icon: Globe },
  { name: 'PostgreSQL', detail: 'Jobs + outbox', icon: Database },
  { name: 'Publisher', detail: 'Publish', icon: Waypoints },
  { name: 'Redis / BullMQ', detail: 'Queues', icon: Layers3 },
  { name: 'Workers', detail: 'Process', icon: Server },
  { name: 'Provider', detail: 'Sandbox', icon: Boxes },
];
export function ProcessingFlow({ overview, submitting }: { overview: Overview | null; submitting: boolean }) {
  const processing = (overview?.counts.processing ?? 0) > 0;
  const completed = (overview?.counts.completed ?? 0) > 0;
  const failed = (overview?.dlq.open ?? 0) > 0;
  return <Panel className="flow-panel">
    <div className="section-heading"><div className="section-icon"><Activity size={21} /></div><div><h2>Live Processing Flow</h2><p>Backend activity across the processing pipeline.</p></div></div>
    <div className="flow-diagram">
      <div className="flow-stages">
        {stages.map(({ name, detail, icon: Icon }, i) => <div className="flow-stage-wrap" key={name}>
          <div className={`flow-stage ${(i < 2 && submitting) || (i === 2 && !!overview?.total) || (i >= 5 && processing) ? 'flow-active' : ''}`}>
            <Icon size={24} strokeWidth={1.8} /><strong>{name}</strong><small>{detail}</small>
          </div>
          {i < stages.length - 1 && <span className={submitting || processing ? 'flow-connector moving' : 'flow-connector'}><ArrowRight className="flow-arrow" size={17} /></span>}
        </div>)}
      </div>
      <div className="flow-outcomes">
        <span className={completed ? 'outcome success-on' : 'outcome'}><CheckCircle2 size={15} /> Completed</span>
        <span className={failed ? 'outcome failure-on' : 'outcome'}><TriangleAlert size={15} /> DLQ</span>
      </div>
    </div>
    <p className="flow-caption">Activity reflects aggregate job states. Individual stage events are not exposed.</p>
  </Panel>;
}
