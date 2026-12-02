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
