import { ArrowLeft, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type { PortalRoute, SetupStatus } from '../types/portal.ts';

interface AdminLoginPageProps {
  setupStatus: SetupStatus | null;
  onNavigate: (route: PortalRoute) => void;
}

export function AdminLoginPage({ setupStatus, onNavigate }: AdminLoginPageProps) {
  const { signInAdmin } = useAuth();
  const { showToast } = useToast();

  const [username, setUsername] = useState('');
  const [matricNumber, setMatricNumber] = useState('');
  const [surname, setSurname] = useState('');
  const [adminActivationCode, setAdminActivationCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const notReady =
    setupStatus !== null && (!setupStatus.connected || !setupStatus.schemaReady || !setupStatus.hasAdmin);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await signInAdmin({
        username,
        matricNumber,
        surname,
        adminActivationCode,
      });
      if (!result.ok) {
        setError(result.error || 'Unable to sign in.');
        return;
      }
      showToast('Administrator signed in', 'success', 'Welcome to the CCE Admin Console.');
      onNavigate('admin-dashboard');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50 py-12">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#0B1F3A]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Homepage
        </button>

        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="flex items-center gap-2.5 text-[#0B1F3A]">
            <ShieldCheck className="h-6 w-6 text-[#A87E15]" />
            <h1 className="font-display text-2xl font-bold tracking-tight">Administrator Login</h1>
          </div>
          <p className="mt-2 text-sm text-slate-600">
            All four administrator credentials are verified on the server before access is granted.
          </p>

          {notReady && (
            <div className="mt-5 rounded-xl border border-[#C59B27]/40 bg-[#FBF5E3] p-4 text-xs leading-relaxed text-[#0B1F3A]">
              <p className="font-semibold">Initial setup not finished yet</p>
              <p className="mt-1">
                {!setupStatus?.connected || !setupStatus?.schemaReady
                  ? 'Supabase must be connected and tables created before signing in.'
                  : 'No administrator account exists yet. Provision the administrator account in the Setup Guide.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('setup')}
                className="mt-2.5 font-semibold underline underline-offset-4"
              >
                Open Setup Checklist
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="admin-username" className="block text-xs font-semibold text-slate-700">
                Administrator Username
              </label>
              <input
                id="admin-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter administrator username"
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="admin-matric" className="block text-xs font-semibold text-slate-700">
                12-Digit Matriculation Number
              </label>
              <input
                id="admin-matric"
                type="text"
                inputMode="numeric"
                required
                pattern="^260403010\d{3}$"
                value={matricNumber}
                onChange={(e) => setMatricNumber(e.target.value)}
                placeholder="260403010XXX"
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="admin-surname" className="block text-xs font-semibold text-slate-700">
                Surname
              </label>
              <input
                id="admin-surname"
                type="text"
                required
                value={surname}
                onChange={(e) => setSurname(e.target.value)}
                placeholder="Enter administrator surname"
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="admin-code" className="block text-xs font-semibold text-slate-700">
                Administrator Activation Code
              </label>
              <div className="relative mt-1.5">
                <input
                  id="admin-code"
                  type={showCode ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={adminActivationCode}
                  onChange={(e) => setAdminActivationCode(e.target.value)}
                  placeholder="Enter administrator activation code"
                  className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowCode((prev) => !prev)}
                  aria-label={showCode ? 'Hide activation code' : 'Show activation code'}
                  className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  {showCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
            >
              <Lock className="h-4 w-4" />
              {submitting ? 'Verifying Credentials...' : 'Sign In to Admin Console'}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
