import type { NextFunction, Request, Response } from 'express';
import { getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin } from '../config/supabase.ts';
import { getClientIp, getRequestId, logError, logWarn } from '../utils/logger.ts';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: 'admin' | 'student';
  firstName: string;
  surname: string;
  matricNumber: string | null;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') {
    return null;
  }
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return null;
  }
  return parts[1].trim() || null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const path = req.originalUrl || req.path;

  try {
    const token = extractBearerToken(req);
    if (!token) {
      logWarn('auth-middleware', 'MISSING_BEARER_TOKEN', {
        requestId,
        method: req.method,
        path,
        ip,
        hasAuthorizationHeader: Boolean(req.headers.authorization),
      });
      res.status(401).json({ error: 'Authentication required.', requestId });
      return;
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      const envStatus = getEnvStatus();
      logError('auth-middleware', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
        requestId,
        path,
        missingVars: envStatus.missingVars,
        runtimeSource: envStatus.runtimeSource,
      });
      res.status(500).json({
        error: 'Database connection is not configured yet.',
        requestId,
      });
      return;
    }

    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData.user) {
      logWarn('auth-middleware', 'INVALID_OR_EXPIRED_TOKEN', {
        requestId,
        method: req.method,
        path,
        ip,
        supabaseAuthError: userError?.message || 'No user returned for token',
        supabaseAuthStatus: (userError as { status?: number } | null)?.status || null,
      });
      res.status(401).json({
        error: 'Your session has expired or is invalid. Please sign in again.',
        requestId,
      });
      return;
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, role, first_name, surname, matric_number, is_active')
      .eq('id', userData.user.id)
      .maybeSingle();

    if (profileError) {
      logError('auth-middleware', 'PROFILE_LOOKUP_FAILED', profileError, {
        requestId,
        userId: userData.user.id,
        path,
        ip,
      });
      res.status(500).json({ error: 'Unable to verify account profile.', requestId });
      return;
    }

    if (!profile || !profile.is_active) {
      logWarn('auth-middleware', 'PROFILE_MISSING_OR_INACTIVE', {
        requestId,
        userId: userData.user.id,
        profileFound: Boolean(profile),
        isActive: profile?.is_active ?? null,
        role: profile?.role ?? null,
        path,
        ip,
      });
      res.status(401).json({
        error: 'This account is inactive or lacks portal access.',
        requestId,
      });
      return;
    }

    req.authUser = {
      id: profile.id,
      email: userData.user.email || '',
      role: profile.role === 'admin' ? 'admin' : 'student',
      firstName: profile.first_name,
      surname: profile.surname,
      matricNumber: profile.matric_number,
    };

    next();
  } catch (err) {
    logError('auth-middleware', 'UNEXPECTED_AUTH_ERROR', err, {
      requestId,
      method: req.method,
      path,
      ip,
    });
    res.status(500).json({ error: 'Unable to verify authentication session.', requestId });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  await requireAuth(req, res, () => {
    const requestId = getRequestId(req);
    if (!req.authUser || req.authUser.role !== 'admin') {
      logWarn('auth-middleware', 'ADMIN_ROLE_DENIED', {
        requestId,
        userId: req.authUser?.id || null,
        actualRole: req.authUser?.role || null,
        matricNumber: req.authUser?.matricNumber || null,
        method: req.method,
        path: req.originalUrl || req.path,
        ip: getClientIp(req),
      });
      res.status(403).json({ error: 'Administrator access is required.', requestId });
      return;
    }
    next();
  });
}

export async function requireStudent(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  await requireAuth(req, res, () => {
    const requestId = getRequestId(req);
    if (!req.authUser || req.authUser.role !== 'student') {
      logWarn('auth-middleware', 'STUDENT_ROLE_DENIED', {
        requestId,
        userId: req.authUser?.id || null,
        actualRole: req.authUser?.role || null,
        method: req.method,
        path: req.originalUrl || req.path,
        ip: getClientIp(req),
      });
      res.status(403).json({ error: 'Student access is required.', requestId });
      return;
    }
    next();
  });
}
