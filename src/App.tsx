import { ArrowLeft, Lock, ShieldAlert } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Navbar } from './components/Navbar.tsx';
import { PublicHomePage } from './components/PublicHomePage.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ToastProvider } from './context/ToastContext.tsx';

const AdminLoginPage = lazy(() =>
  import('./components/AdminLoginPage.tsx').then((m) => ({ default: m.AdminLoginPage })),
);
const StudentLoginPage = lazy(() =>
  import('./components/StudentPortalAuthPages.tsx').then((m) => ({
    default: m.StudentLoginPage,
  })),
);
const StudentActivationPage = lazy(() =>
  import('./components/StudentPortalAuthPages.tsx').then((m) => ({
    default: m.StudentActivationPage,
  })),
);
const AdminDashboardPage = lazy(() =>
  import('./components/AdminDashboardPage.tsx').then((m) => ({ default: m.AdminDashboardPage })),
);
const StudentDashboardPage = lazy(() =>
  import('./components/StudentDashboardPage.tsx').then((m) => ({
    default: m.StudentDashboardPage,
  })),
);
const SetupWizardPage = lazy(() =>
  import('./components/SetupWizardPage.tsx').then((m) => ({ default: m.SetupWizardPage })),
);
import type { AuthUser, PortalRoute, PublicOverview } from './types/portal.ts';
import { logClientError, readApiResponse } from './utils/api.ts';

function getInitialRoute(): PortalRoute {
  if (typeof window !== 'undefined') {
    const pathname = window.location.pathname.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    if (pathname === '/admin/setup' || pathname === '/setup' || params.get('setup') === '1') {
      return 'admin-setup';
    }
    if (pathname === '/admin' || pathname === '/admin/login') {
      return 'admin-login';
    }
    if (pathname === '/login' || pathname === '/student/login') {
      return 'student-login';
    }
    if (pathname === '/activate' || pathname === '/student/activate') {
      return 'student-activate';
    }
  }
  return 'home';
}

function AdminOnlyRouteGuard({
  user,
  onNavigate,
}: {
  user: AuthUser | null;
  onNavigate: (route: PortalRoute) => void;
}) {
  const isStudent = user?.role === 'student';

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50 py-14">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-700">
            {isStudent ? <ShieldAlert className="h-6 w-6" /> : <Lock className="h-6 w-6" />}
          </div>
          <h1 className="mt-4 font-display text-xl font-bold text-[#0B1F3A]">
            {isStudent ? 'Administrator Access Denied' : 'Administrator Sign-In Required'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {isStudent
              ? 'This environment setup area is strictly restricted to portal administrators. Student accounts cannot view or modify system configuration.'
              : 'Environment configuration and database setup tools are restricted to authenticated portal administrators.'}
          </p>
          <div className="mt-6 flex flex-col gap-3">
            {!isStudent && (
              <button
                type="button"
                onClick={() => onNavigate('admin-login')}
                className="inline-flex h-11 items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53]"
              >
                Sign In as Administrator
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('home')}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" />
              Return to Student Portal Homepage
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

function PortalShell() {
  const { user } = useAuth();
  const [route, setRoute] = useState<PortalRoute>(getInitialRoute);
  const [publicOverview, setPublicOverview] = useState<PublicOverview | null>(null);
  const [loading, setLoading] = useState(true);

  const loadPublicOverview = useCallback(async () => {
    setLoading(true);
    try {
      const publicRes = await fetch('/api/public/overview');
      const parsed = await readApiResponse<PublicOverview>(publicRes);
      if (parsed.ok && parsed.data) {
        setPublicOverview(parsed.data);
      } else {
        logClientError('public-overview', 'OVERVIEW_HTTP_ERROR', new Error(parsed.error || 'Failed'), {
          endpoint: '/api/public/overview',
          status: parsed.status,
          requestId: parsed.requestId,
        });
      }
    } catch (err) {
      logClientError('public-overview', 'OVERVIEW_NETWORK_ERROR', err, {
        endpoint: '/api/public/overview',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPublicOverview();
  }, [loadPublicOverview]);

  const handleNavigate = useCallback((nextRoute: PortalRoute, sectionId?: string) => {
    setRoute(nextRoute);

    if (typeof window !== 'undefined' && nextRoute === 'home') {
      if (window.location.pathname !== '/' || window.location.search) {
        window.history.replaceState(null, '', '/');
      }
    }

    if (sectionId) {
      window.setTimeout(() => {
        const target = document.getElementById(sectionId);
        target?.scrollIntoView({ behavior: 'smooth' });
      }, 40);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const portalUnavailable =
    publicOverview !== null && (!publicOverview.connected || !publicOverview.schemaReady);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <Navbar currentRoute={route} onNavigate={handleNavigate} user={user} />

      <Suspense
        fallback={
          <main className="min-h-[calc(100vh-4rem)] bg-slate-50 px-4 py-16 text-center text-sm text-slate-600">
            Loading portal workspace...
          </main>
        }
      >
        {route === 'home' && (
          <PublicHomePage
            overview={publicOverview}
            loading={loading}
            onNavigate={handleNavigate}
          />
        )}

        {route === 'admin-setup' &&
          (user?.role === 'admin' ? (
            <SetupWizardPage onNavigate={handleNavigate} />
          ) : (
            <AdminOnlyRouteGuard user={user} onNavigate={handleNavigate} />
          ))}

        {route === 'admin-login' && <AdminLoginPage onNavigate={handleNavigate} />}

        {route === 'admin-dashboard' &&
          (user?.role === 'admin' ? (
            <AdminDashboardPage onNavigate={handleNavigate} />
          ) : (
            <AdminLoginPage onNavigate={handleNavigate} />
          ))}

        {route === 'student-login' && (
          <StudentLoginPage portalUnavailable={portalUnavailable} onNavigate={handleNavigate} />
        )}

        {route === 'student-activate' && (
          <StudentActivationPage portalUnavailable={portalUnavailable} onNavigate={handleNavigate} />
        )}

        {route === 'student-dashboard' &&
          (user?.role === 'student' ? (
            <StudentDashboardPage onNavigate={handleNavigate} />
          ) : (
            <StudentLoginPage portalUnavailable={portalUnavailable} onNavigate={handleNavigate} />
          ))}
      </Suspense>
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
