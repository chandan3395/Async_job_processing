import { Zap, Network, ListFilter, TriangleAlert, type LucideIcon } from 'lucide-react';

export interface NavigationItem {
  path: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

export const navigation: NavigationItem[] = [
  { path: '/workload-generator', label: 'Workload Generator', description: 'Configure and observe asynchronous workloads.', icon: Zap },
  { path: '/architecture-flow', label: 'Architecture Flow', description: 'Explore the journey of a job through the system.', icon: Network },
  { path: '/job-explorer', label: 'Job Explorer', description: 'Browse jobs and inspect their execution history.', icon: ListFilter },
  { path: '/dead-letter-queue', label: 'Dead Letter Queue', description: 'Inspect failed jobs and manage replay history.', icon: TriangleAlert },
];
