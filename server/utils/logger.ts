import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';

export interface RequestWithContext extends Request {
  requestId?: string;
}

const SENSITIVE_KEY_PATTERN =
  /password|secret|pepper|token|code_hash|activationcode|recoverycode|adminactivationcode|bootstrapkey|authorization|apikey|service_role/i;

export function createRequestId(): string {
  return `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function getRequestId(req?: Request): string {
  if (!req) return 'no_request';
  const r = req as RequestWithContext;
  if (!r.requestId) {
    r.requestId = createRequestId();
  }
  return r.requestId;
}

export function getClientIp(req?: Request): string | null {
  if (!req) return null;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || null;
}

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.startsWith('Bearer ')) return 'Bearer [REDACTED]';
    if (value.startsWith('sb_secret_')) return '[REDACTED_SUPABASE_SECRET]';
    return value.length > 500 ? `${value.slice(0, 500)}...[truncated]` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactSensitive(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v !== 'boolean' && SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function extractErrorDetails(error: unknown): Record<string, unknown> {
  if (!error) {
    return { message: 'Unknown error (empty)' };
  }

  if (error instanceof Error) {
    const e = error as Error & {
      code?: string;
      details?: string;
      hint?: string;
      status?: number;
      statusCode?: number;
    };
    return {
      name: e.name,
      message: e.message,
      ...(e.code ? { code: e.code } : {}),
      ...(e.details ? { details: e.details } : {}),
      ...(e.hint ? { hint: e.hint } : {}),
      ...(e.status ? { status: e.status } : {}),
      ...(e.statusCode ? { statusCode: e.statusCode } : {}),
      stack: e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : undefined,
    };
  }

  if (typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    return {
      ...(obj.code !== undefined ? { code: obj.code } : {}),
      ...(obj.message !== undefined ? { message: obj.message } : {}),
      ...(obj.details !== undefined ? { details: obj.details } : {}),
      ...(obj.hint !== undefined ? { hint: obj.hint } : {}),
      ...(obj.status !== undefined ? { status: obj.status } : {}),
      ...(obj.name !== undefined ? { name: obj.name } : {}),
    };
  }

  return { message: String(error) };
}

export function logInfo(scope: string, event: string, context: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'INFO',
      scope,
      event,
      ...(redactSensitive(context) as Record<string, unknown>),
    }),
  );
}

export function logWarn(scope: string, event: string, context: Record<string, unknown> = {}) {
  console.warn(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'WARN',
      scope,
      event,
      ...(redactSensitive(context) as Record<string, unknown>),
    }),
  );
}

export function logError(
  scope: string,
  event: string,
  error: unknown,
  context: Record<string, unknown> = {},
) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'ERROR',
      scope,
      event,
      error: extractErrorDetails(error),
      ...(redactSensitive(context) as Record<string, unknown>),
    }),
  );
}

export interface DetailedAuditParams {
  req?: Request;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome: 'SUCCESS' | 'FAILED' | 'DENIED' | 'LOCKED' | 'REVOKED';
  summary: string;
  details?: Record<string, unknown>;
}

/**
 * Inserts a detailed, structured, secret-redacted record into public.audit_logs.
 * Logs any persistence failure via logError instead of silently dropping it.
 */
export async function writeDetailedAuditLog(
  supabase: SupabaseClient | null,
  params: DetailedAuditParams,
): Promise<void> {
  if (!supabase) {
    logWarn('audit-log', 'SKIPPED_NO_SUPABASE', {
      action: params.action,
      targetType: params.targetType,
      summary: params.summary,
    });
    return;
  }

  const requestId = getRequestId(params.req);
  const ip = getClientIp(params.req);

  const enrichedDetails = redactSensitive({
    summary: params.summary,
    outcome: params.outcome,
    requestId,
    method: params.req?.method || null,
    path: params.req?.originalUrl || params.req?.path || null,
    userAgent: params.req?.headers['user-agent'] || null,
    recordedAt: new Date().toISOString(),
    ...(params.details || {}),
  }) as Record<string, unknown>;

  try {
    const { error } = await supabase.from('audit_logs').insert({
      actor_id: params.actorId,
      action: params.action,
      target_type: params.targetType,
      target_id: params.targetId ?? null,
      details: enrichedDetails,
      ip_address: ip,
    });

    if (error) {
      logError('audit-log', 'INSERT_FAILED', error, {
        requestId,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId ?? null,
      });
    }
  } catch (err) {
    logError('audit-log', 'INSERT_EXCEPTION', err, {
      requestId,
      action: params.action,
      targetType: params.targetType,
    });
  }
}
