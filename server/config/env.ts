import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

// Ephemeral fallback pepper in memory if CODE_PEPPER / ACTIVATION_CODE_PEPPER is not set yet.
// For production persistence across restarts, set CODE_PEPPER in Secrets/.env.
const ephemeralPepper = crypto.randomBytes(32).toString('hex');

export interface EnvStatus {
  supabaseUrlPresent: boolean;
  supabaseAnonKeyPresent: boolean;
  supabaseServiceRolePresent: boolean;
  codePepperPresent: boolean;
  adminActivationCodeEnvPresent: boolean;
  isConfigured: boolean;
  missingVars: string[];
  bootstrapKeyRequired: boolean;
  runtimeSource: string;
}

function sanitizeAuthDomain(raw: string): string {
  const cleaned = (raw || 'portal.lasustech-cce.local')
    .trim()
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0]
    .toLowerCase();
  if (!cleaned || !cleaned.includes('.')) {
    return 'portal.lasustech-cce.local';
  }
  return cleaned;
}

export function getEnvConfig() {
  const supabaseUrl = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ''
  ).trim();

  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  const supabaseServiceRoleKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();

  const configuredPepper = (
    process.env.CODE_PEPPER ||
    process.env.ACTIVATION_CODE_PEPPER ||
    ''
  ).trim();

  return {
    port: Number(process.env.PORT || 3000),
    nodeEnv: process.env.NODE_ENV || 'development',
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    activationCodePepper: configuredPepper || ephemeralPepper,
    codePepperConfigured: Boolean(configuredPepper),
    adminBootstrapKey: (process.env.ADMIN_BOOTSTRAP_KEY || '').trim(),
    // Separate server-side secret for administrator activation code (distinct from ADMIN_BOOTSTRAP_KEY)
    adminActivationCode: (process.env.ADMIN_ACTIVATION_CODE || '').trim(),
    portalAuthDomain: sanitizeAuthDomain(process.env.PORTAL_AUTH_DOMAIN || ''),
  };
}

export function getEnvStatus(): EnvStatus {
  const cfg = getEnvConfig();
  const missingVars: string[] = [];
  if (!cfg.supabaseUrl) missingVars.push('SUPABASE_URL');
  if (!cfg.supabaseAnonKey) missingVars.push('SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY)');
  if (!cfg.supabaseServiceRoleKey) {
    missingVars.push('SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)');
  }
  if (!cfg.codePepperConfigured && (cfg.nodeEnv === 'production' || Boolean(process.env.VERCEL))) {
    missingVars.push('CODE_PEPPER');
  }

  const runtimeSource = process.env.VERCEL
    ? 'Vercel Serverless Environment Variables (process.env)'
    : 'Node.js Backend Environment (process.env)';

  return {
    supabaseUrlPresent: Boolean(cfg.supabaseUrl),
    supabaseAnonKeyPresent: Boolean(cfg.supabaseAnonKey),
    supabaseServiceRolePresent: Boolean(cfg.supabaseServiceRoleKey),
    codePepperPresent: cfg.codePepperConfigured,
    adminActivationCodeEnvPresent: Boolean(cfg.adminActivationCode),
    isConfigured: missingVars.length === 0,
    missingVars,
    bootstrapKeyRequired: Boolean(cfg.adminBootstrapKey),
    runtimeSource,
  };
}
