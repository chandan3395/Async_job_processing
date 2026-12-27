import { Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { navigation } from './navigation';
import { PlaceholderPage } from './pages/PlaceholderPage';

export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/workload-generator" replace />} />
        {navigation.map(item => <Route key={item.path} path={item.path} element={<PlaceholderPage item={item} />} />)}
        <Route path="*" element={<Navigate to="/workload-generator" replace />} />
      </Route>
    </Routes>
  );
}
