import { lazy, Suspense } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import AppShell from './app/AppShell';
import { useAuth } from './app/AuthProvider';
import { getErrorMessage } from './lib/api';
import { Button, Spinner } from './components/ui';
import { LogoMark } from './components/Logo';
import NotFoundPage from './pages/NotFoundPage';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const InboxPage = lazy(() => import('./pages/InboxPage'));
const CalendarPage = lazy(() => import('./pages/CalendarPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const AssistantPage = lazy(() => import('./pages/AssistantPage'));
const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage'));
const ObservationsPage = lazy(() => import('./pages/ObservationsPage'));
const MemoryPage = lazy(() => import('./pages/MemoryPage'));
const IntegrationsPage = lazy(() => import('./pages/IntegrationsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

function SplashScreen({ message = 'Собираем пространство…' }: { message?: string }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <span className="splash__glow" aria-hidden="true" />
      <span className="splash__mark" aria-hidden="true">
        <LogoMark size={64} />
      </span>
      <div className="splash__word">SYNODA</div>
      <div className="splash__tagline">Личный командный центр</div>
      <div className="splash__loading">
        <Spinner size={18} />
        <span>{message}</span>
      </div>
    </div>
  );
}

function AuthErrorScreen() {
  const { bootstrapError, retryBootstrap } = useAuth();
  return (
    <div className="splash splash--error" role="alert">
      <span className="splash__mark" aria-hidden="true">
        <LogoMark size={64} />
      </span>
      <div className="splash__word">SYNODA</div>
      <div className="splash__error-card">
        <h1>Не удалось связаться с сервером</h1>
        <p>
          Проверьте, что backend SYNODA запущен и доступен по этому адресу. Затем попробуйте войти снова.
        </p>
        <code>{getErrorMessage(bootstrapError)}</code>
        <div className="splash__error-actions">
          <Button
            variant="primary"
            onClick={retryBootstrap}
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          >
            Повторить подключение
          </Button>
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Перезагрузить страницу
          </Button>
        </div>
      </div>
    </div>
  );
}

function LoginRoute() {
  const { status } = useAuth();
  if (status === 'loading') return <SplashScreen message="Проверяем сессию…" />;
  if (status === 'error') return <AuthErrorScreen />;
  if (status === 'authenticated') return <Navigate to="/" replace />;
  return (
    <Suspense fallback={<SplashScreen message="Открываем вход…" />}>
      <LoginPage />
    </Suspense>
  );
}

function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <SplashScreen />;
  if (status === 'error') return <AuthErrorScreen />;
  if (status === 'anonymous') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return <Outlet />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route index element={<DashboardPage />} />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="tasks" element={<TasksPage />} />
          <Route path="assistant" element={<AssistantPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="observations" element={<ObservationsPage />} />
          <Route path="memory" element={<MemoryPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
