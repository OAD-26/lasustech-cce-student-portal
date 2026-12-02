import { useCallback, useEffect, useState } from 'react';
import { AdminDashboardPage } from './components/AdminDashboardPage.tsx';
import { AdminLoginPage } from './components/AdminLoginPage.tsx';
import { Navbar } from './components/Navbar.tsx';
import { PublicHomePage } from './components/PublicHomePage.tsx';
import { SetupWizardPage } from './components/SetupWizardPage.tsx';
import { StudentDashboardPage } from './components/StudentDashboardPage.tsx';
import { StudentActivationPage, StudentLoginPage } from './components/StudentPortalAuthPages.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ToastProvider } from './context/ToastContext.tsx';
import type { PortalRoute, PublicOverview, SetupStatus } from './types/portal.ts';

function PortalShell() {
  const { user } = useAuth();
  const [route, setRoute] = useState<PortalRoute>('home');
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [publicOverview, setPublicOverview] = useState<PublicOverview | null>(null);
  const [loading, setLoading] = useState(true);

  const loadPortalState = useCallback(async () => {
    setLoading(true);
    try {
      const [setupRes, publicRes] = await Promise.all([
        fetch('/api/setup/status'),
        fetch('/api/public/overview'),
      ]);

      if (setupRes.ok) {
        setSetupStatus(await setupRes.json());
      }
      if (publicRes.ok) {
        setPublicOverview(await publicRes.json());
      }
    } catch {
      // Keep honest null/disconnected state if server is unreachable
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPortalState();
  }, [loadPortalState]);

  const handleNavigate = (nextRoute: PortalRoute, sectionId?: string) => {
    setRoute(nextRoute);
    if (sectionId) {
      window.setTimeout(() => {
        const target = document.getElementById(sectionId);
        target?.scrollIntoView({ behavior: 'smooth' });
      }, 40);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <Navbar currentRoute={route} onNavigate={handleNavigate} user={user} />

      {route === 'home' && (
        <PublicHomePage
          overview={publicOverview}
          setupStatus={setupStatus}
          loading={loading}
          onNavigate={handleNavigate}
        />
      )}

      {route === 'setup' && (
        <SetupWizardPage
          setupStatus={setupStatus}
          onRefreshStatus={loadPortalState}
          onNavigate={handleNavigate}
        />
      )}

      {route === 'admin-login' && (
        <AdminLoginPage setupStatus={setupStatus} onNavigate={handleNavigate} />
      )}

      {route === 'admin-dashboard' && <AdminDashboardPage onNavigate={handleNavigate} />}

      {route === 'student-login' && (
        <StudentLoginPage setupStatus={setupStatus} onNavigate={handleNavigate} />
      )}

      {route === 'student-activate' && (
        <StudentActivationPage setupStatus={setupStatus} onNavigate={handleNavigate} />
      )}

      {route === 'student-dashboard' && <StudentDashboardPage onNavigate={handleNavigate} />}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <PortalShell />
      </AuthProvider>
    </ToastProvider>
  );
}
