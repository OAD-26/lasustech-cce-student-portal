import { ArrowLeft, CheckCircle2, Copy, Eye, EyeOff, KeyRound, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type { PortalRoute } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';

interface StudentAuthProps {
  portalUnavailable?: boolean;
  onNavigate: (route: PortalRoute) => void;
}

const RESERVED_ADMIN_MATRIC = '260403010001';

function cleanMatricInput(raw: string): string {
  return raw.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u2010-\u2015\u2212\s-]+/g, '');
}

function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;

  const pick = (charset: string) => {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    return charset[buf[0] % charset.length];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function StudentLoginPage({ portalUnavailable = false, onNavigate }: StudentAuthProps) {
  const { signInStudent } = useAuth();
  const { showToast } = useToast();

  const [mode, setMode] = useState<'login' | 'verify-activate' | 'recover'>('login');
  const [matricNumber, setMatricNumber] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [recoverSurname, setRecoverSurname] = useState('');
  const [recoverCode, setRecoverCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (cleanMatricInput(matricNumber) === RESERVED_ADMIN_MATRIC) {
      setError(`${RESERVED_ADMIN_MATRIC} is reserved for Administrator Login. Open Admin Login instead.`);
      return;
    }
    setLoading(true);
    try {
      const result = await signInStudent(matricNumber, password);
      if (!result.ok) {
        setError(result.error || 'Unable to sign in.');
        return;
      }
      showToast('Signed in', 'success', 'Welcome to your LASUSTECH CCE Student Portal.');
      onNavigate('student-dashboard');
    } finally {
      setLoading(false);
    }
  };

  const handleRecover = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (cleanMatricInput(matricNumber) === RESERVED_ADMIN_MATRIC) {
      setError(`${RESERVED_ADMIN_MATRIC} is reserved for Administrator Login.`);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/auth/student/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matricNumber,
          surname: recoverSurname,
          recoveryCode: recoverCode,
          newPassword,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        setError(parsed.error || 'Unable to reset password.');
        return;
      }
      showToast('Password updated', 'success', 'Sign in now using your matric number and new password.');
      setMode('login');
      setPassword('');
      setRecoverSurname('');
      setRecoverCode('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      logClientError('student-auth', 'PASSWORD_RECOVERY_NETWORK_ERROR', err, {
        endpoint: '/api/auth/student/recover',
        matricNumber,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error resetting password (${detail}).`);
    } finally {
      setLoading(false);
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
            <Lock className="h-5 w-5 text-[#A87E15]" />
            <h1 className="font-display text-2xl font-bold tracking-tight">
              {mode === 'recover' ? 'Reset Portal Password' : 'Student Portal Access'}
            </h1>
          </div>

          {mode !== 'recover' && (
            <div className="mt-4 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('login');
                }}
                className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                  mode === 'login' ? 'bg-white text-[#0B1F3A] shadow-sm' : 'text-slate-600'
                }`}
              >
                Sign In (Activated)
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('verify-activate');
                }}
                className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                  mode === 'verify-activate'
                    ? 'bg-white text-[#0B1F3A] shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Verify &amp; Activate
              </button>
            </div>
          )}

          {portalUnavailable && (
            <div className="mt-5 rounded-xl border border-[#C59B27]/40 bg-[#FBF5E3] p-4 text-xs leading-relaxed text-[#0B1F3A]">
              <p className="font-semibold">Student portal temporarily unavailable</p>
              <p className="mt-1">
                Sign-in is temporarily unavailable right now. Please try again shortly or contact
                your 100-level class administrator.
              </p>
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

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="student-matric"
                  className="block text-xs font-semibold text-slate-700"
                >
                  12-Digit Matriculation Number
                </label>
                <input
                  id="student-matric"
                  type="text"
                  inputMode="numeric"
                  required
                  pattern="^260403010\d{3}$"
                  value={matricNumber}
                  onChange={(e) => setMatricNumber(cleanMatricInput(e.target.value))}
                  placeholder="260403010002"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="student-password"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="student-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your portal password"
                    className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
              >
                {loading ? 'Signing In...' : 'Sign In'}
              </button>
            </form>
          )}

          {mode === 'verify-activate' && (
            <div className="mt-6">
              <StudentActivationFlow
                onSuccess={(activatedMatric) => {
                  setMatricNumber(cleanMatricInput(activatedMatric));
                  setPassword('');
                  setMode('login');
                  setError(null);
                }}
              />
            </div>
          )}

          {mode === 'recover' && (
            <form onSubmit={handleRecover} className="mt-6 space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
                Enter your 12-digit matriculation number, registered surname (any case), and the
                single-use <strong className="text-[#0B1F3A]">Recovery Code</strong> (
                <code className="font-mono">CCE-XXXX-XXX</code>) generated for you by your class
                administrator.
              </div>

              <div>
                <label htmlFor="recover-matric" className="block text-xs font-semibold text-slate-700">
                  12-Digit Matriculation Number
                </label>
                <input
                  id="recover-matric"
                  type="text"
                  inputMode="numeric"
                  required
                  pattern="^260403010\d{3}$"
                  value={matricNumber}
                  onChange={(e) => setMatricNumber(cleanMatricInput(e.target.value))}
                  placeholder="260403010002"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="recover-surname" className="block text-xs font-semibold text-slate-700">
                  Surname (uppercase or lowercase accepted)
                </label>
                <input
                  id="recover-surname"
                  type="text"
                  required
                  value={recoverSurname}
                  onChange={(e) => setRecoverSurname(e.target.value)}
                  placeholder="Your registered surname"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="recover-code" className="block text-xs font-semibold text-slate-700">
                  Admin Recovery Code
                </label>
                <input
                  id="recover-code"
                  type="text"
                  required
                  value={recoverCode}
                  onChange={(e) =>
                    setRecoverCode(
                      e.target.value.replace(/[\u2010-\u2015\u2212]/g, '-').toUpperCase().trim(),
                    )
                  }
                  placeholder="CCE-XXXX-XXX"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm uppercase text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="recover-new-pass" className="block text-xs font-semibold text-slate-700">
                    New Password (minimum 8 characters)
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const generated = generateStrongPassword(12);
                        setNewPassword(generated);
                        setConfirmNewPassword(generated);
                        setShowNewPassword(true);
                        setShowConfirmNewPassword(true);
                        showToast('Password generated', 'success', 'Copy and save this password before submitting.');
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-[#0B1F3A] hover:bg-slate-100"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Generate Password
                    </button>
                    {newPassword && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(newPassword);
                            showToast('New password copied', 'success');
                          } catch {
                            showToast('Unable to copy automatically', 'error', 'Please copy the password from the box.');
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Copy className="h-3 w-3" />
                        Copy
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative mt-1.5">
                  <input
                    id="recover-new-pass"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Choose a new private password"
                    className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
                  >
                    {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label
                  htmlFor="recover-confirm-pass"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Confirm New Password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="recover-confirm-pass"
                    type={showConfirmNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmNewPassword((prev) => !prev)}
                    aria-label={
                      showConfirmNewPassword ? 'Hide confirm password' : 'Show confirm password'
                    }
                    className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
                  >
                    {showConfirmNewPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
              >
                {loading ? 'Updating Password...' : 'Reset Password'}
              </button>
            </form>
          )}

          <div className="mt-6 flex items-center justify-between border-t border-slate-200 pt-4 text-xs">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMode((prev) => (prev === 'recover' ? 'login' : 'recover'));
              }}
              className="font-medium text-slate-600 hover:text-[#0B1F3A] hover:underline"
            >
              {mode === 'recover' ? 'Back to Student Login' : 'Forgot password?'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('student-activate')}
              className="font-semibold text-[#0B1F3A] hover:underline"
            >
              Activation page
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

function StudentActivationFlow({ onSuccess }: { onSuccess: (activatedMatric: string) => void }) {
  const { showToast } = useToast();
  const [step, setStep] = useState<'identity' | 'code' | 'password'>('identity');
  const [matricNumber, setMatricNumber] = useState('');
  const [surname, setSurname] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [verifiedFirstName, setVerifiedFirstName] = useState('');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showActPassword, setShowActPassword] = useState(false);
  const [showActConfirmPassword, setShowActConfirmPassword] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleVerifyIdentity = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (cleanMatricInput(matricNumber) === RESERVED_ADMIN_MATRIC) {
      setError(`${RESERVED_ADMIN_MATRIC} is reserved for Administrator Login.`);
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/auth/student/activate/verify-identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matricNumber, surname }),
      });
      const parsed = await readApiResponse<{ studentPreview?: { firstName?: string } }>(response);
      if (!parsed.ok) {
        setError(parsed.error || 'Verification could not be completed.');
        return;
      }
      setVerifiedFirstName(parsed.data?.studentPreview?.firstName || 'Student');
      setStep('code');
      showToast('Student record verified', 'success', 'Enter your CCE-XXXX-XXX activation code.');
    } catch (err) {
      logClientError('student-activate', 'VERIFY_IDENTITY_NETWORK_ERROR', err, {
        endpoint: '/api/auth/student/activate/verify-identity',
        matricNumber,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error contacting verification service (${detail}).`);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const response = await fetch('/api/auth/student/activate/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matricNumber, surname, activationCode }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        setError(parsed.error || 'Unable to verify activation code.');
        return;
      }
      setStep('password');
      showToast('Activation code verified', 'success', 'Now create your private password.');
    } catch (err) {
      logClientError('student-activate', 'VERIFY_CODE_NETWORK_ERROR', err, {
        endpoint: '/api/auth/student/activate/verify',
        matricNumber,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error contacting verification service (${detail}).`);
    } finally {
      setLoading(false);
    }
  };

  const handleComplete = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/auth/student/activate/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matricNumber,
          surname,
          activationCode,
          password,
          recoveryEmail,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        setError(parsed.error || 'Could not complete activation.');
        return;
      }
      showToast(
        'Account activated',
        'success',
        'Sign in with your matriculation number and password.',
      );
      onSuccess(matricNumber);
    } catch (err) {
      logClientError('student-activate', 'COMPLETE_ACTIVATION_NETWORK_ERROR', err, {
        endpoint: '/api/auth/student/activate/complete',
        matricNumber,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error completing activation (${detail}).`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
        <span className={step === 'identity' ? 'font-semibold text-[#0B1F3A]' : ''}>
          1. Verify Student
        </span>
        <span aria-hidden="true">·</span>
        <span className={step === 'code' ? 'font-semibold text-[#0B1F3A]' : ''}>
          2. Activation Code
        </span>
        <span aria-hidden="true">·</span>
        <span className={step === 'password' ? 'font-semibold text-[#0B1F3A]' : ''}>
          3. Create Password
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {step === 'identity' && (
        <form onSubmit={handleVerifyIdentity} className="space-y-4">
          <div>
            <label htmlFor="act-matric" className="block text-xs font-semibold text-slate-700">
              12-Digit Matriculation Number
            </label>
            <input
              id="act-matric"
              type="text"
              inputMode="numeric"
              required
              pattern="^260403010\d{3}$"
              value={matricNumber}
              onChange={(e) => setMatricNumber(cleanMatricInput(e.target.value))}
              placeholder="260403010002"
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="act-surname" className="block text-xs font-semibold text-slate-700">
              Surname (uppercase or lowercase accepted)
            </label>
            <input
              id="act-surname"
              type="text"
              required
              value={surname}
              onChange={(e) => setSurname(e.target.value)}
              placeholder="Enter your surname as uploaded"
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
          >
            {loading ? 'Verifying Student Record...' : 'Verify Identity & Continue'}
          </button>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={handleVerifyCode} className="space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span>Student record verified for {verifiedFirstName}.</span>
          </div>

          <div>
            <label htmlFor="act-code" className="block text-xs font-semibold text-slate-700">
              Private Activation Code (CCE-XXXX-XXX)
            </label>
            <input
              id="act-code"
              type="text"
              required
              value={activationCode}
              onChange={(e) =>
                setActivationCode(
                  e.target.value.replace(/[\u2010-\u2015\u2212]/g, '-').toUpperCase(),
                )
              }
              placeholder="CCE-XXXX-XXX"
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm uppercase text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('identity');
              }}
              className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-11 flex-1 items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
            >
              {loading ? 'Verifying Code...' : 'Verify Activation Code'}
            </button>
          </div>
        </form>
      )}

      {step === 'password' && (
        <form onSubmit={handleComplete} className="space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span>Activation code accepted for {verifiedFirstName}.</span>
          </div>

          <div>
            <label htmlFor="act-pass" className="block text-xs font-semibold text-slate-700">
              Create Private Password (minimum 8 characters)
            </label>
            <div className="relative mt-1.5">
              <input
                id="act-pass"
                type={showActPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Choose a strong private password"
                className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowActPassword((prev) => !prev)}
                aria-label={showActPassword ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
              >
                {showActPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="act-pass-confirm"
              className="block text-xs font-semibold text-slate-700"
            >
              Confirm Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="act-pass-confirm"
                type={showActConfirmPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                className="h-11 w-full rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowActConfirmPassword((prev) => !prev)}
                aria-label={showActConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
              >
                {showActConfirmPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="act-email" className="block text-xs font-semibold text-slate-700">
              Optional Recovery Email (only if you own a personal email)
            </label>
            <input
              id="act-email"
              type="email"
              value={recoveryEmail}
              onChange={(e) => setRecoveryEmail(e.target.value)}
              placeholder="Optional: student@example.com"
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
          >
            {loading ? 'Activating Account...' : 'Activate My Account'}
          </button>
        </form>
      )}
    </div>
  );
}

export function StudentActivationPage({ onNavigate }: StudentAuthProps) {
  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50 py-12">
      <div className="mx-auto max-w-lg px-4 sm:px-6">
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
            <KeyRound className="h-5 w-5 text-[#A87E15]" />
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Activate Student Account
            </h1>
          </div>
          <p className="mt-2 text-sm text-slate-600">
            Verify your uploaded student record with your 12-digit matriculation number and surname,
            then enter your single-use activation code and choose a private password.
          </p>

          <div className="my-5 flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#0B1F3A]" />
            <p>
              For privacy, the portal never confirms whether a matriculation number or surname
              exists unless all eligibility checks pass.
            </p>
          </div>

          <StudentActivationFlow onSuccess={() => onNavigate('student-login')} />

          <div className="mt-6 border-t border-slate-200 pt-4 text-center text-xs text-slate-600">
            Already activated?{' '}
            <button
              type="button"
              onClick={() => onNavigate('student-login')}
              className="font-semibold text-[#0B1F3A] hover:underline"
            >
              Sign in to Student Portal
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
