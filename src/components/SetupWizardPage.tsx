import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Database,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type { PortalRoute, SetupStatus } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';

interface SetupWizardPageProps {
  onNavigate: (route: PortalRoute) => void;
}

export function SetupWizardPage({ onNavigate }: SetupWizardPageProps) {
  const { user, authFetch } = useAuth();
  const { showToast } = useToast();

  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [sqlContent, setSqlContent] = useState<string>('');
  const [upgradeSqlContent, setUpgradeSqlContent] = useState<string>('');
  const [mediaSqlContent, setMediaSqlContent] = useState<string>('');
  const [receiptSqlContent, setReceiptSqlContent] = useState<string>('');
  const [coursesMediaSqlContent, setCoursesMediaSqlContent] = useState<string>('');
  const [showSql, setShowSql] = useState(false);
  const [selectedSqlFile, setSelectedSqlFile] = useState<'001' | '003' | '004' | '005' | '006'>('001');

  const [username, setUsername] = useState('');
  const [matricNumber, setMatricNumber] = useState('');
  const [firstName, setFirstName] = useState('');
  const [surname, setSurname] = useState('');
  const [adminActivationCode, setAdminActivationCode] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [bootstrapKey, setBootstrapKey] = useState('');
  const [creatingAdmin, setCreatingAdmin] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const loadProtectedSetup = useCallback(async () => {
    if (!user || user.role !== 'admin') {
      return;
    }

    setChecking(true);
    setStatusError(null);
    try {
      const [statusRes, sql001Res, sql003Res, sql004Res, sql005Res, sql006Res] = await Promise.all([
        authFetch('/api/setup/status'),
        authFetch('/api/setup/migration-sql'),
        authFetch('/api/setup/migration-sql?file=003'),
        authFetch('/api/setup/migration-sql?file=004'),
        authFetch('/api/setup/migration-sql?file=005'),
        authFetch('/api/setup/migration-sql?file=006'),
      ]);

      const parsedStatus = await readApiResponse<SetupStatus>(statusRes);
      if (!parsedStatus.ok || !parsedStatus.data) {
        setStatusError(parsedStatus.error || 'Unable to verify administrator environment status.');
      } else {
        setSetupStatus(parsedStatus.data);
      }

      const parsed001 = await readApiResponse<{ sql?: string }>(sql001Res);
      if (parsed001.ok && parsed001.data?.sql) {
        setSqlContent(parsed001.data.sql);
      }

      const parsed003 = await readApiResponse<{ sql?: string }>(sql003Res);
      if (parsed003.ok && parsed003.data?.sql) {
        setUpgradeSqlContent(parsed003.data.sql);
      }

      const parsed004 = await readApiResponse<{ sql?: string }>(sql004Res);
      if (parsed004.ok && parsed004.data?.sql) {
        setMediaSqlContent(parsed004.data.sql);
      }

      const parsed005 = await readApiResponse<{ sql?: string }>(sql005Res);
      if (parsed005.ok && parsed005.data?.sql) {
        setReceiptSqlContent(parsed005.data.sql);
      }

      const parsed006 = await readApiResponse<{ sql?: string }>(sql006Res);
      if (parsed006.ok && parsed006.data?.sql) {
        setCoursesMediaSqlContent(parsed006.data.sql);
      }
    } catch (err) {
      logClientError('admin-setup', 'LOAD_SETUP_STATUS_FAILED', err, {
        endpoint: '/api/setup/status',
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setStatusError(`Network error reaching protected administrator setup service (${detail}).`);
    } finally {
      setChecking(false);
    }
  }, [authFetch, user]);

  useEffect(() => {
    if (!user || user.role !== 'admin') {
      onNavigate('admin-login');
      return;
    }
    loadProtectedSetup();
  }, [user, loadProtectedSetup, onNavigate]);

  if (!user || user.role !== 'admin') {
    return null;
  }

  const handleTestConnection = async () => {
    await loadProtectedSetup();
    showToast('Environment check completed', 'info');
  };

  const handleCopySql = async (text: string, label: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast(
        `${label} copied`,
        'success',
        'Paste this into your Supabase SQL Editor and click Run.',
      );
    } catch (err) {
      logClientError('admin-setup', 'COPY_SQL_CLIPBOARD_FAILED', err, { label });
      showToast('Copy failed', 'error', 'Select the SQL text below and copy it manually.');
    }
  };

  const handleCreateFirstAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setAdminError(null);
    setCreatingAdmin(true);

    try {
      const response = await authFetch('/api/setup/bootstrap-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          matricNumber,
          firstName,
          surname,
          adminActivationCode,
          recoveryEmail,
          bootstrapKey,
        }),
      });

      const parsed = await readApiResponse<{ message?: string }>(response);
      if (!parsed.ok) {
        setAdminError(parsed.error || 'Could not create administrator account.');
        return;
      }

      showToast(
        'Administrator account created',
        'success',
        'Sign in via Administrator Login with your username, matric number, surname, and admin activation code.',
      );
      await loadProtectedSetup();
    } catch (err) {
      logClientError('admin-setup', 'BOOTSTRAP_ADMIN_NETWORK_ERROR', err, {
        endpoint: '/api/setup/bootstrap-admin',
        matricNumber,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setAdminError(
        `Could not reach the backend server (${detail}). Click "Test Connection" above and retry.`,
      );
    } finally {
      setCreatingAdmin(false);
    }
  };

  const envOk = Boolean(setupStatus?.env.isConfigured);
  const connected = Boolean(setupStatus?.connected);
  const schemaReady = Boolean(setupStatus?.schemaReady);
  const needsUpgrade = Boolean(setupStatus?.needsUpgradeMigration);
  const hasAdmin = Boolean(setupStatus?.hasAdmin);

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50 py-10">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={() => onNavigate('admin-dashboard')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#0B1F3A]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Admin Console
        </button>

        <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-[#A87E15]">
              Protected Administrator Environment Setup
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold text-[#0B1F3A] sm:text-3xl">
              Supabase &amp; Administrator Setup Checklist
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Restricted to authenticated administrators. Signed in as{' '}
              <span className="font-semibold text-[#0B1F3A]">
                {user.firstName} {user.surname}
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={checking}
            className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-[#0B1F3A] hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking...' : 'Test Connection'}
          </button>
        </div>

        {statusError && (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            {statusError}
          </div>
        )}

        <div className="mt-8 space-y-6">
          {/* Step 1: Environment Variables */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                {envOk && connected ? (
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
                ) : (
                  <XCircle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
                )}
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#0B1F3A]">
                    Step 1. Backend Environment Variables (Vercel / Node Runtime)
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    These checks read server-side{' '}
                    <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">process.env</code>{' '}
                    from your Vercel Project Environment Variables (or local Node{' '}
                    <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">.env</code>) — not
                    Supabase Edge Function Secrets.
                  </p>
                  {setupStatus?.env.runtimeSource && (
                    <p className="mt-1 text-xs font-medium text-slate-500">
                      Active backend source: {setupStatus.env.runtimeSource}
                    </p>
                  )}
                </div>
              </div>
              <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                {checking && !setupStatus ? 'Checking...' : envOk && connected ? 'Connected' : 'Pending'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  name: 'SUPABASE_URL',
                  ok: setupStatus?.env.supabaseUrlPresent,
                  label: setupStatus?.env.supabaseUrlPresent ? 'Set' : 'Missing',
                },
                {
                  name: 'SUPABASE_PUBLISHABLE_KEY',
                  ok:
                    Boolean(setupStatus?.env.supabaseAnonKeyPresent) &&
                    setupStatus?.publicAuthKeyHealthy !== false,
                  label: !setupStatus?.env.supabaseAnonKeyPresent
                    ? 'Missing'
                    : setupStatus?.publicAuthKeyHealthy === false
                      ? 'Invalid Key'
                      : 'Set',
                },
                {
                  name: 'SUPABASE_SECRET_KEY',
                  ok: setupStatus?.env.supabaseServiceRolePresent,
                  label: setupStatus?.env.supabaseServiceRolePresent ? 'Set' : 'Missing',
                },
                {
                  name: 'CODE_PEPPER',
                  ok: setupStatus?.env.codePepperPresent,
                  label: setupStatus?.env.codePepperPresent ? 'Set' : 'Missing',
                },
              ].map((item) => (
                <div
                  key={item.name}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5"
                >
                  <span className="font-mono text-xs font-medium text-slate-800">{item.name}</span>
                  <span
                    className={`text-xs font-semibold ${
                      !setupStatus
                        ? 'text-slate-500'
                        : item.ok
                          ? 'text-emerald-700'
                          : item.label === 'Invalid Key'
                            ? 'text-red-700'
                            : 'text-amber-700'
                    }`}
                  >
                    {!setupStatus ? 'Checking...' : item.label}
                  </span>
                </div>
              ))}
            </div>

            {setupStatus?.publicAuthKeyHealthy === false && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-300 bg-red-50 p-3.5 text-xs leading-relaxed text-red-900"
              >
                <p className="font-semibold">Supabase Public Key Mismatch Detected</p>
                <p className="mt-1">
                  {setupStatus.publicAuthKeyError ||
                    'Your SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY was rejected by Supabase Auth (Invalid API key).'}{' '}
                  Copy the exact public/anon key from{' '}
                  <strong>Supabase Dashboard → Project Settings → API</strong> and update it in AI
                  Studio Secrets and Vercel Environment Variables.
                </p>
              </div>
            )}

            <p className="mt-3 text-xs text-slate-500">
              <code>CODE_PEPPER</code> must be a persistent random secret set identically in AI Studio
              Secrets and Vercel Environment Variables so student activation and recovery codes verify
              reliably across restarts and serverless deployments. Also configure{' '}
              <code>PORTAL_AUTH_DOMAIN</code> and <code>ADMIN_BOOTSTRAP_KEY</code>.
            </p>
          </section>

          {/* Step 2: SQL Migration */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                {schemaReady ? (
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
                ) : (
                  <Database className="mt-0.5 h-6 w-6 shrink-0 text-[#0B1F3A]" />
                )}
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#0B1F3A]">
                    Step 2. Database Tables &amp; Security Rules
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {needsUpgrade
                      ? 'Your initial tables exist, but migration 003_matric_and_admin_auth.sql needs to be run in Supabase SQL Editor.'
                      : 'Open your Supabase Dashboard → SQL Editor → New Query, paste the migration script below, and click Run.'}
                  </p>
                </div>
              </div>
              <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                {!setupStatus
                  ? 'Checking...'
                  : schemaReady
                    ? 'Tables Ready'
                    : needsUpgrade
                      ? 'Upgrade Needed'
                      : 'Not Run Yet'}
              </span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => handleCopySql(sqlContent, 'Full SQL migration')}
                disabled={!sqlContent}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B1F3A] px-4 text-xs font-semibold text-white hover:bg-[#132E53] disabled:opacity-50"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Full SQL Migration (001)
              </button>
              {upgradeSqlContent && (
                <button
                  type="button"
                  onClick={() => handleCopySql(upgradeSqlContent, 'Upgrade SQL (003)')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0B1F3A] bg-white px-4 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Upgrade SQL (003)
                </button>
              )}
              {mediaSqlContent && (
                <button
                  type="button"
                  onClick={() => handleCopySql(mediaSqlContent, 'Media & Timetables SQL (004)')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0B1F3A] bg-white px-4 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Media &amp; Timetables SQL (004)
                </button>
              )}
              {receiptSqlContent && (
                <button
                  type="button"
                  onClick={() => handleCopySql(receiptSqlContent, 'Payment Receipts SQL (005)')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0B1F3A] bg-white px-4 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Payment Receipts SQL (005)
                </button>
              )}
              {coursesMediaSqlContent && (
                <button
                  type="button"
                  onClick={() =>
                    handleCopySql(coursesMediaSqlContent, 'Courses & Media Centre SQL (006)')
                  }
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#0B1F3A] bg-white px-4 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Courses &amp; Media Centre SQL (006)
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSql((prev) => !prev)}
                className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {showSql ? 'Hide SQL Script' : 'Inspect SQL Script'}
              </button>
            </div>

            {showSql && (
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: '001', label: '001 Initial Schema', content: sqlContent },
                      { id: '003', label: '003 Matric & Admin', content: upgradeSqlContent },
                      { id: '004', label: '004 Media & Timetables', content: mediaSqlContent },
                      { id: '005', label: '005 Payment Receipts', content: receiptSqlContent },
                      { id: '006', label: '006 Courses & Media Centre', content: coursesMediaSqlContent },
                    ] as const
                  )
                    .filter((item) => Boolean(item.content))
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedSqlFile(item.id)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          selectedSqlFile === item.id
                            ? 'bg-[#0B1F3A] text-white'
                            : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                </div>
                <pre className="max-h-80 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {selectedSqlFile === '006'
                    ? coursesMediaSqlContent || sqlContent
                    : selectedSqlFile === '005'
                      ? receiptSqlContent || sqlContent
                      : selectedSqlFile === '004'
                        ? mediaSqlContent || sqlContent
                        : selectedSqlFile === '003'
                          ? upgradeSqlContent || sqlContent
                          : sqlContent}
                </pre>
              </div>
            )}
          </section>

          {/* Step 3: Administrator Provisioning Status */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                {hasAdmin ? (
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
                ) : (
                  <UserPlus className="mt-0.5 h-6 w-6 shrink-0 text-[#0B1F3A]" />
                )}
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#0B1F3A]">
                    Step 3. Administrator Provisioning Status
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {hasAdmin
                      ? 'An administrator account is active in the database. One-time bootstrap is permanently locked.'
                      : 'Assign the administrator role securely in the database. The administrator activation code is stored as a secure server hash.'}
                  </p>
                </div>
              </div>
              <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                {!setupStatus ? 'Checking...' : hasAdmin ? 'Configured' : 'Waiting'}
              </span>
            </div>

            {hasAdmin ? (
              <div className="mt-5">
                <button
                  type="button"
                  onClick={() => onNavigate('admin-dashboard')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53]"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Return to Admin Console
                </button>
              </div>
            ) : !connected || !schemaReady ? (
              <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
                Complete Steps 1 and 2, then click <strong>Test Connection</strong> above to verify
                database tables.
              </p>
            ) : (
              <form onSubmit={handleCreateFirstAdmin} className="mt-5 space-y-4">
                {adminError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
                  >
                    {adminError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="setup-username"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Administrator Username
                    </label>
                    <input
                      id="setup-username"
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Oluwafemi"
                      className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="setup-matric"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      12-Digit Matriculation Number
                    </label>
                    <input
                      id="setup-matric"
                      type="text"
                      required
                      pattern="^260403010\d{3}$"
                      value={matricNumber}
                      onChange={(e) => setMatricNumber(e.target.value)}
                      placeholder="260403010001"
                      className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="setup-first-name"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      First Name
                    </label>
                    <input
                      id="setup-first-name"
                      type="text"
                      required
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      placeholder="Ayomide"
                      className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="setup-surname"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Surname
                    </label>
                    <input
                      id="setup-surname"
                      type="text"
                      required
                      value={surname}
                      onChange={(e) => setSurname(e.target.value)}
                      placeholder="OLUWAFEMI"
                      className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="setup-admin-code"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Administrator Activation Code (minimum 12 characters, private)
                  </label>
                  <input
                    id="setup-admin-code"
                    type="password"
                    required
                    minLength={12}
                    value={adminActivationCode}
                    onChange={(e) => setAdminActivationCode(e.target.value)}
                    placeholder="Enter your private administrator activation code"
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="setup-email" className="block text-xs font-semibold text-slate-700">
                    Optional Contact Email
                  </label>
                  <input
                    id="setup-email"
                    type="email"
                    value={recoveryEmail}
                    onChange={(e) => setRecoveryEmail(e.target.value)}
                    placeholder="Optional: admin@example.com"
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>

                {setupStatus?.env.bootstrapKeyRequired && (
                  <div>
                    <label
                      htmlFor="setup-bootstrap-key"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Bootstrap Setup Key (ADMIN_BOOTSTRAP_KEY — separate from Admin Code)
                    </label>
                    <input
                      id="setup-bootstrap-key"
                      type="password"
                      required
                      value={bootstrapKey}
                      onChange={(e) => setBootstrapKey(e.target.value)}
                      placeholder="Enter your configured ADMIN_BOOTSTRAP_KEY"
                      className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={creatingAdmin}
                  className="inline-flex h-11 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                >
                  {creatingAdmin ? 'Provisioning Administrator...' : 'Create First Administrator'}
                </button>
              </form>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
