import crypto from 'node:crypto';
import { getEnvConfig } from '../config/env.ts';

// Unambiguous uppercase letters and digits only (excludes O, 0, I, 1)
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACTIVATION_CODE_REGEX = /^CCE-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}$/;

// Civil & Construction Engineering 12-digit matriculation format: 260403010XXX
export const CCE_MATRIC_PREFIX = '260403010';
export const ADMIN_MATRIC_NUMBER = '260403010001';
const MATRIC_REGEX = /^260403010\d{3}$/;

export const ACTIVATION_CODE_TTL_DAYS = 30;
export const MAX_ACTIVATION_FAILED_ATTEMPTS = 5;
export const MAX_ADMIN_FAILED_LOGIN_ATTEMPTS = 5;
export const ADMIN_LOCKOUT_MINUTES = 15;

function randomChars(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * Generates an easy-to-read, cryptographically random student activation code
 * in the format CCE-XXXX-XXX, excluding O, 0, I, and 1.
 */
export function generateReadableActivationCode(): string {
  return `CCE-${randomChars(4)}-${randomChars(3)}`;
}

function stripInvisibleUnicode(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
}

export function normalizePersonName(raw: string): string {
  return stripInvisibleUnicode(raw).trim().replace(/\s+/g, ' ');
}

export function normalizeActivationCode(rawCode: string): string {
  const cleaned = stripInvisibleUnicode(rawCode)
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

  const compact = cleaned.replace(/-/g, '');
  const compactMatch = compact.match(/^CCE([A-Z0-9]{4})([A-Z0-9]{3})$/);
  if (compactMatch) {
    return `CCE-${compactMatch[1]}-${compactMatch[2]}`;
  }

  return cleaned;
}

export function isValidActivationCodeFormat(code: string): boolean {
  return ACTIVATION_CODE_REGEX.test(normalizeActivationCode(code));
}

/**
 * Computes a server-peppered HMAC-SHA256 hash of a code.
 * Plaintext codes are never stored in PostgreSQL.
 */
export function hashActivationCode(rawCode: string): string {
  const cfg = getEnvConfig();
  const normalized = normalizeActivationCode(rawCode);
  return crypto
    .createHmac('sha256', cfg.activationCodePepper)
    .update(normalized)
    .digest('hex');
}

export function hashAdminActivationCode(rawCode: string): string {
  const cfg = getEnvConfig();
  return crypto
    .createHmac('sha256', cfg.activationCodePepper)
    .update(`admin:${stripInvisibleUnicode(rawCode).trim()}`)
    .digest('hex');
}

export function computeExpiryIso(days = ACTIVATION_CODE_TTL_DAYS): string {
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return expiresAt.toISOString();
}

export function normalizeMatricNumber(raw: string): string {
  return stripInvisibleUnicode(raw)
    .replace(/[\u2010-\u2015\u2212\s-]+/g, '')
    .trim();
}

export function isValidCceMatricNumber(raw: string): boolean {
  return MATRIC_REGEX.test(normalizeMatricNumber(raw));
}

export function isValidStudentMatricNumber(raw: string): boolean {
  const clean = normalizeMatricNumber(raw);
  return MATRIC_REGEX.test(clean) && clean !== ADMIN_MATRIC_NUMBER;
}

export function normalizeSurname(raw: string): string {
  return normalizePersonName(raw).toLowerCase();
}

/**
 * Builds a deterministic, valid internal Supabase Auth email address for
 * accounts without a verified personal email address.
 */
export function buildInternalStudentEmail(matricNumber: string): string {
  const cfg = getEnvConfig();
  const slug = normalizeMatricNumber(matricNumber)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `student-${slug}@${cfg.portalAuthDomain}`;
}

export function buildInternalAdminEmail(username: string): string {
  const cfg = getEnvConfig();
  const slug = username
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `admin-${slug}@${cfg.portalAuthDomain}`;
}

const CCE_DEPARTMENT_ALIASES = new Set([
  'civil and construction engineering',
  'civil and construction eng',
  'civil and construction',
  'civil engineering',
  'department of civil and construction engineering',
  'dept of civil and construction engineering',
  'cce',
  'lasustech cce',
]);

export function canonicalizeDepartment(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Civil & Construction Engineering';
  const normalized = trimmed
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    CCE_DEPARTMENT_ALIASES.has(normalized) ||
    (normalized.includes('civil') && normalized.includes('construction'))
  ) {
    return 'Civil & Construction Engineering';
  }
  return trimmed;
}

export function isCivilEngineeringDepartment(department: string): boolean {
  const canonical = canonicalizeDepartment(department);
  const clean = canonical.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  return clean === 'civil and construction engineering' || clean === 'cce';
}

export function parseStudentLevel(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return [100, 200, 300, 400, 500].includes(raw) ? raw : 100;
  }
  const match = String(raw ?? '').match(/\b(100|200|300|400|500)\b/);
  if (match) {
    return Number(match[1]);
  }
  return 100;
}
