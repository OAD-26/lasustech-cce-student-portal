import type { NextFunction, Request, Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.ts';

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
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      res.status(500).json({
        error: 'Database connection is not configured yet.',
      });
      return;
    }

    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData.user) {
      res.status(401).json({ error: 'Your session has expired or is invalid. Please sign in again.' });
      return;
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, role, first_name, surname, matric_number, is_active')
      .eq('id', userData.user.id)
      .maybeSingle();

    if (profileError || !profile || !profile.is_active) {
      res.status(401).json({ error: 'This account is inactive or lacks portal access.' });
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
  } catch {
    res.status(500).json({ error: 'Unable to verify authentication session.' });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  await requireAuth(req, res, () => {
    if (!req.authUser || req.authUser.role !== 'admin') {
      res.status(401).json({ error: 'Administrator access is required.' });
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
    if (!req.authUser || req.authUser.role !== 'student') {
      res.status(401).json({ error: 'Student access is required.' });
      return;
    }
    next();
  });
}
