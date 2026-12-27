import { Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { navigation } from './navigation';
import { DeadLetterQueue } from './pages/DeadLetterQueue';
import { WorkloadGenerator } from './pages/WorkloadGenerator';
import { ArchitectureFlow } from './pages/ArchitectureFlow';
import { JobExplorer } from './pages/JobExplorer';

export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/workload-generator" replace />} />
        {navigation.map(item => <Route key={item.path} path={item.path} element={item.path === '/workload-generator' ? <WorkloadGenerator /> : item.path === '/architecture-flow' ? <ArchitectureFlow /> : item.path === '/job-explorer' ? <JobExplorer /> : <DeadLetterQueue />} />)}
        <Route path="*" element={<Navigate to="/workload-generator" replace />} />
      </Route>
    </Routes>
  );
}
