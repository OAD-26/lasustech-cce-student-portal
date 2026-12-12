import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import type { AuthUser, StudentRecord } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';

export interface AdminLoginInput {
  username: string;
  matricNumber: string;
  surname: string;
  adminActivationCode: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  student: StudentRecord | null;
  accessToken: string | null;
  signInAdmin: (input: AdminLoginInput) => Promise<{ ok: boolean; error?: string }>;
  signInStudent: (
    matricNumber: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  // Keep access tokens strictly in React memory — never in localStorage or sessionStorage.
  const [user, setUser] = useState<AuthUser | null>(null);
  const [student, setStudent] = useState<StudentRecord | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const signInAdmin = useCallback(async (input: AdminLoginInput) => {
    try {
      const response = await fetch('/api/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });

      const parsed = await readApiResponse<{ accessToken: string; user: AuthUser }>(response);
      if (!parsed.ok || !parsed.data) {
        return { ok: false, error: parsed.error || 'Unable to sign in.' };
      }

      setAccessToken(parsed.data.accessToken);
      setUser(parsed.data.user);
      setStudent(null);
      return { ok: true };
    } catch (err) {
      logClientError('auth', 'ADMIN_LOGIN_NETWORK_ERROR', err, {
        endpoint: '/api/auth/admin/login',
        matricNumber: input.matricNumber,
      });
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Unable to reach authentication server: ${err.message}`
            : 'Unable to reach authentication server.',
      };
    }
  }, []);

  const signInStudent = useCallback(async (matricNumber: string, password: string) => {
    try {
      const response = await fetch('/api/auth/student/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matricNumber, password }),
      });

      const parsed = await readApiResponse<{
        accessToken: string;
        user: AuthUser;
        student?: StudentRecord;
      }>(response);
      if (!parsed.ok || !parsed.data) {
        return { ok: false, error: parsed.error || 'Unable to sign in.' };
      }

      setAccessToken(parsed.data.accessToken);
      setUser(parsed.data.user);
      setStudent(parsed.data.student || null);
      return { ok: true };
    } catch (err) {
      logClientError('auth', 'STUDENT_LOGIN_NETWORK_ERROR', err, {
        endpoint: '/api/auth/student/login',
        matricNumber,
      });
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Unable to reach authentication server: ${err.message}`
            : 'Unable to reach authentication server.',
      };
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) {
        await readApiResponse(response);
      }
    } catch (err) {
      logClientError('auth', 'LOGOUT_NETWORK_ERROR', err, {
        endpoint: '/api/auth/logout',
      });
    } finally {
      setAccessToken(null);
      setUser(null);
      setStudent(null);
    }
  }, []);

  const authFetch = useCallback(
    async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (accessToken) {
        headers.set('Authorization', `Bearer ${accessToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      // Expired/invalid session: drop local auth state so the UI returns to login
      if (res.status === 401 && accessToken) {
        setAccessToken(null);
        setUser(null);
        setStudent(null);
      }
      return res;
    },
    [accessToken],
  );

  return (
    <AuthContext.Provider
      value={{ user, student, accessToken, signInAdmin, signInStudent, signOut, authFetch }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
