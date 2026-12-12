import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnvConfig, getEnvStatus } from './env.ts';

let cachedAdminClient: SupabaseClient | null = null;
let cachedPublicClient: SupabaseClient | null = null;
let cachedSignature = '';

/**
 * Returns the Supabase Admin client (uses SUPABASE_SERVICE_ROLE_KEY).
 * NEVER import or expose this client or its key to the frontend.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  const status = getEnvStatus();
  if (!status.isConfigured) {
    return null;
  }

  const cfg = getEnvConfig();
  const sig = `${cfg.supabaseUrl}|${cfg.supabaseServiceRoleKey}|${cfg.supabaseAnonKey}`;
  if (cachedAdminClient && cachedSignature === sig) {
    return cachedAdminClient;
  }

  cachedAdminClient = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  cachedPublicClient = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  cachedSignature = sig;
  return cachedAdminClient;
}

let cachedVerifiedPublicClient: SupabaseClient | null = null;
let cachedVerifiedPublicSig = '';
let cachedHealthCheck: {
  signature: string;
  checkedAt: number;
  healthy: boolean;
  workingKey: string | null;
  error: string | null;
} | null = null;

const HEALTH_CACHE_TTL_MS = 30_000;

/**
 * Returns the Supabase public-key client used exclusively on the server
 * for Auth signInWithPassword checks without leaking credentials.
 */
export function getSupabasePublic(): SupabaseClient | null {
  if (!getSupabaseAdmin()) {
    return null;
  }
  return cachedPublicClient;
}

export function isSupabaseApiKeyError(error: { message?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return (
    msg.includes('invalid api key') ||
    msg.includes('no api key found') ||
    msg.includes('apikey')
  );
}

export async function checkSupabasePublicKeyHealth(forceRefresh = false): Promise<{
  healthy: boolean;
  workingKey: string | null;
  error: string | null;
}> {
  const cfg = getEnvConfig();
  if (!cfg.supabaseUrl || cfg.supabasePublicKeyCandidates.length === 0) {
    return {
      healthy: false,
      workingKey: null,
      error: 'Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY.',
    };
  }

  const sig = `${cfg.supabaseUrl}|${cfg.supabasePublicKeyCandidates.map((c) => c.key).join('|')}`;
  if (
    !forceRefresh &&
    cachedHealthCheck &&
    cachedHealthCheck.signature === sig &&
    Date.now() - cachedHealthCheck.checkedAt < HEALTH_CACHE_TTL_MS
  ) {
    return {
      healthy: cachedHealthCheck.healthy,
      workingKey: cachedHealthCheck.workingKey,
      error: cachedHealthCheck.error,
    };
  }

  const baseUrl = cfg.supabaseUrl.replace(/\/+$/, '');
  let lastRejection: string | null = null;
  let sawNetworkFailure = false;

  for (const candidate of cfg.supabasePublicKeyCandidates) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const response = await fetch(`${baseUrl}/auth/v1/settings`, {
        method: 'GET',
        headers: {
          apikey: candidate.key,
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      if (response.ok) {
        cachedHealthCheck = {
          signature: sig,
          checkedAt: Date.now(),
          healthy: true,
          workingKey: candidate.key,
          error: null,
        };
        return { healthy: true, workingKey: candidate.key, error: null };
      }

      const bodyText = await response.text().catch(() => '');
      const bodyLower = bodyText.toLowerCase();
      if (
        response.status === 401 ||
        response.status === 403 ||
        bodyLower.includes('invalid api key') ||
        bodyLower.includes('apikey')
      ) {
        lastRejection = `${candidate.envName}: Invalid API key (HTTP ${response.status}).`;
      } else {
        sawNetworkFailure = true;
      }
    } catch {
      sawNetworkFailure = true;
    }
  }

  if (lastRejection) {
    cachedHealthCheck = {
      signature: sig,
      checkedAt: Date.now(),
      healthy: false,
      workingKey: null,
      error: `${lastRejection} Update SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY to match your active Supabase project.`,
    };
    return {
      healthy: false,
      workingKey: null,
      error: cachedHealthCheck.error,
    };
  }

  const fallbackResult = {
    healthy: sawNetworkFailure,
    workingKey: cfg.supabaseAnonKey || null,
    error: null,
  };
  return fallbackResult;
}

export async function resolveWorkingSupabasePublic(): Promise<{
  client: SupabaseClient | null;
  healthy: boolean;
  error: string | null;
}> {
  const adminClient = getSupabaseAdmin();
  if (!adminClient) {
    return {
      client: null,
      healthy: false,
      error: 'Database authentication is not configured yet.',
    };
  }

  const cfg = getEnvConfig();
  const health = await checkSupabasePublicKeyHealth(false);
  if (!health.healthy) {
    return {
      client: null,
      healthy: false,
      error:
        health.error ||
        'Supabase public API key (SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY) is invalid for this project.',
    };
  }

  const activeKey = health.workingKey || cfg.supabaseAnonKey;
  if (!activeKey) {
    return {
      client: null,
      healthy: false,
      error: 'Missing SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY.',
    };
  }

  const sig = `${cfg.supabaseUrl}|${activeKey}`;
  if (cachedVerifiedPublicClient && cachedVerifiedPublicSig === sig) {
    return { client: cachedVerifiedPublicClient, healthy: true, error: null };
  }

  cachedVerifiedPublicClient = createClient(cfg.supabaseUrl, activeKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
  cachedVerifiedPublicSig = sig;
  return { client: cachedVerifiedPublicClient, healthy: true, error: null };
}

