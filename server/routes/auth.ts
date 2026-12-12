import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { getEnvConfig, getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin, getSupabasePublic } from '../config/supabase.ts';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { authRateLimiter } from '../middleware/rateLimit.ts';
import {
  ADMIN_LOCKOUT_MINUTES,
  buildInternalStudentEmail,
  hashActivationCode,
  hashAdminActivationCode,
  isCivilEngineeringDepartment,
  isValidActivationCodeFormat,
  isValidCceMatricNumber,
  isValidStudentMatricNumber,
  MAX_ACTIVATION_FAILED_ATTEMPTS,
  MAX_ADMIN_FAILED_LOGIN_ATTEMPTS,
  normalizeActivationCode,
  normalizeMatricNumber,
  normalizeSurname,
} from '../utils/activationCode.ts';
import {
  getClientIp,
  getRequestId,
  logError,
  logInfo,
  logWarn,
  writeDetailedAuditLog,
} from '../utils/logger.ts';

const router = Router();

const GENERIC_STUDENT_VERIFY_ERROR =
  'Verification could not be completed. Confirm your 12-digit matriculation number, surname, and class dues clearance with your administrator.';

const GENERIC_ACTIVATION_ERROR =
  'Unable to verify activation details. Ensure your matriculation number, surname, 100-level class dues approval, and activation code are valid.';

const GENERIC_RECOVERY_ERROR =
  'Unable to verify recovery details. Ensure your 12-digit matriculation number, registered surname, and single-use CCE-XXXX-XXX recovery code are valid.';

const GENERIC_ADMIN_LOGIN_ERROR =
  'Invalid administrator credentials. All four fields must match an active administrator account.';

const PASSWORD_POLICY_HELP =
  'Your password was rejected by authentication security rules. Choose at least 8 characters combining uppercase, lowercase, and numbers or symbols.';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isPasswordPolicyError(error: { message?: string } | null | undefined): boolean {
  const msg = (error?.message || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('password') ||
    msg.includes('weak') ||
    msg.includes('character') ||
    msg.includes('should contain') ||
    msg.includes('pwned') ||
    msg.includes('too short') ||
    msg.includes('at least')
  );
}

type SupabaseAdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;
type SupabasePublicClient = NonNullable<ReturnType<typeof getSupabasePublic>>;

async function findAuthUserByEmail(supabaseAdmin: SupabaseAdminClient, email: string) {
  const target = email.trim().toLowerCase();
  for (let page = 1; page <= 25; page += 1) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage: 200,
    });
    if (error || !data?.users?.length) {
      return null;
    }
    const match = (data.users as Array<{ id: string; email?: string }>).find((u) => (u.email || '').trim().toLowerCase() === target);
    if (match) {
      return match;
    }
    if (data.users.length < 200) {
      return null;
    }
  }
  return null;
}

async function verifyPasswordSignInWorks(
  supabaseAdmin: SupabaseAdminClient,
  supabasePublic: SupabasePublicClient | null,
  email: string,
  password: string,
): Promise<{ ok: true } | { ok: false; errorMessage: string }> {
  if (!supabasePublic) {
    return { ok: true };
  }
  const { data, error } = await supabasePublic.auth.signInWithPassword({
    email,
    password,
  });
  if (error || !data.user || !data.session) {
    return {
      ok: false,
      errorMessage: error?.message || 'Verification sign-in returned no session',
    };
  }
  await supabaseAdmin.auth.admin.signOut(data.session.access_token).catch(() => {});
  return { ok: true };
}

async function verifyStudentIdentityRecord(
  req: Request,
  matricNumber: string,
  surname: string,
) {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const envStatus = getEnvStatus();
    logError('auth-student-verify-identity', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
      requestId,
      ip,
      missingVars: envStatus.missingVars,
      runtimeSource: envStatus.runtimeSource,
    });
    return {
      ok: false as const,
      status: 500,
      error: 'Student verification is temporarily unavailable. Please contact your class administrator.',
    };
  }

  const normalizedMatric = normalizeMatricNumber(matricNumber);
  const cleanSurname = normalizeSurname(surname);

  if (!isValidStudentMatricNumber(normalizedMatric) || !cleanSurname) {
    logWarn('auth-student-verify-identity', 'INVALID_INPUT_FORMAT', {
      requestId,
      ip,
      matricValid: isValidStudentMatricNumber(normalizedMatric),
      providedMatric: normalizedMatric || null,
      surnameProvided: Boolean(cleanSurname),
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  const { data: student, error: studentErr } = await supabase
    .from('students')
    .select(
      'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
    )
    .eq('matric_number', normalizedMatric)
    .maybeSingle();

  if (studentErr) {
    logError('auth-student-verify-identity', 'STUDENT_QUERY_FAILED', studentErr, {
      requestId,
      ip,
      matricNumber: normalizedMatric,
    });
    return { ok: false as const, status: 500, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (!student) {
    logWarn('auth-student-verify-identity', 'STUDENT_NOT_FOUND', {
      requestId,
      ip,
      matricNumber: normalizedMatric,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: 'STUDENT_VERIFY_IDENTITY_FAILED',
      targetType: 'student',
      outcome: 'FAILED',
      summary: `Identity verification failed: matric ${normalizedMatric} was not found in uploaded student registry.`,
      details: { reason: 'STUDENT_NOT_FOUND', matricNumber: normalizedMatric },
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (normalizeSurname(student.surname) !== cleanSurname) {
    logWarn('auth-student-verify-identity', 'SURNAME_MISMATCH', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: 'STUDENT_VERIFY_IDENTITY_FAILED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'FAILED',
      summary: `Identity verification failed for ${normalizedMatric}: surname did not match registry record.`,
      details: { reason: 'SURNAME_MISMATCH', matricNumber: normalizedMatric },
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
    logWarn('auth-student-verify-identity', 'DEPARTMENT_OR_LEVEL_INELIGIBLE', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      department: student.department,
      level: student.level,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: 'STUDENT_VERIFY_IDENTITY_FAILED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Identity verification denied for ${normalizedMatric}: ineligible department (${student.department}) or level (${student.level}).`,
      details: {
        reason: 'DEPARTMENT_OR_LEVEL_INELIGIBLE',
        matricNumber: normalizedMatric,
        department: student.department,
        level: student.level,
      },
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (student.payment_status !== 'PAID' || student.activation_status !== 'NOT_ACTIVATED') {
    const reason =
      student.payment_status !== 'PAID' ? 'CLASS_DUES_NOT_PAID' : 'ACCOUNT_NOT_IN_NOT_ACTIVATED_STATE';
    logWarn('auth-student-verify-identity', reason, {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      paymentStatus: student.payment_status,
      activationStatus: student.activation_status,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: 'STUDENT_VERIFY_IDENTITY_FAILED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Identity verification denied for ${normalizedMatric}: payment=${student.payment_status}, activation=${student.activation_status}.`,
      details: {
        reason,
        matricNumber: normalizedMatric,
        paymentStatus: student.payment_status,
        activationStatus: student.activation_status,
      },
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  // Require an active, unused, non-expired activation code issued for this student
  const { data: activeCode, error: codeLookupErr } = await supabase
    .from('activation_codes')
    .select('id, expires_at')
    .eq('student_id', student.id)
    .eq('code_type', 'ACTIVATION')
    .is('used_at', null)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (codeLookupErr) {
    logError('auth-student-verify-identity', 'ACTIVATION_CODE_QUERY_FAILED', codeLookupErr, {
      requestId,
      studentId: student.id,
      matricNumber: normalizedMatric,
    });
    return { ok: false as const, status: 500, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (!activeCode || new Date(activeCode.expires_at).getTime() <= Date.now()) {
    const reason = !activeCode ? 'NO_ACTIVE_CODE_ISSUED' : 'ACTIVE_CODE_EXPIRED';
    logWarn('auth-student-verify-identity', reason, {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      expiresAt: activeCode?.expires_at || null,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: 'STUDENT_VERIFY_IDENTITY_FAILED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Identity verification denied for ${normalizedMatric}: ${!activeCode ? 'no unused activation code has been generated yet' : 'issued activation code has expired'}.`,
      details: {
        reason,
        matricNumber: normalizedMatric,
        expiresAt: activeCode?.expires_at || null,
      },
    });
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  logInfo('auth-student-verify-identity', 'IDENTITY_ELIGIBLE', {
    requestId,
    ip,
    studentId: student.id,
    matricNumber: normalizedMatric,
  });

  return { ok: true as const, student };
}

async function verifyActivationEligibility(
  req: Request,
  matricNumber: string,
  surname: string,
  rawCode: string,
  codeType: 'ACTIVATION' | 'RECOVERY',
) {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabase = getSupabaseAdmin();
  const genericError = codeType === 'RECOVERY' ? GENERIC_RECOVERY_ERROR : GENERIC_ACTIVATION_ERROR;
  const failAuditAction =
    codeType === 'RECOVERY' ? 'PASSWORD_RECOVERY_FAILED' : 'ACTIVATION_CODE_VERIFICATION_FAILED';

  if (!supabase) {
    const envStatus = getEnvStatus();
    logError('auth-student-verify-code', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
      requestId,
      ip,
      codeType,
      missingVars: envStatus.missingVars,
    });
    return {
      ok: false as const,
      status: 500,
      error:
        codeType === 'RECOVERY'
          ? 'Password recovery is temporarily unavailable. Please contact your class administrator.'
          : 'Student activation is temporarily unavailable. Please contact your class administrator.',
    };
  }

  const envCfg = getEnvConfig();
  if (process.env.VERCEL && !envCfg.codePepperConfigured) {
    logError(
      'auth-student-verify-code',
      'CODE_PEPPER_MISSING_ON_VERCEL',
      new Error('CODE_PEPPER is not configured in Vercel environment variables'),
      { requestId, ip, codeType },
    );
    return {
      ok: false as const,
      status: 503,
      error:
        'Verification is temporarily unavailable because CODE_PEPPER is not configured on the server. Ask your class administrator to set CODE_PEPPER in Vercel Environment Variables, redeploy, and issue a replacement code.',
    };
  }

  const normalizedMatric = normalizeMatricNumber(matricNumber);
  const cleanSurname = normalizeSurname(surname);
  const normalizedCode = normalizeActivationCode(rawCode);

  if (
    !isValidStudentMatricNumber(normalizedMatric) ||
    !cleanSurname ||
    !isValidActivationCodeFormat(normalizedCode)
  ) {
    logWarn('auth-student-verify-code', 'INVALID_FORMAT', {
      requestId,
      ip,
      codeType,
      matricValid: isValidStudentMatricNumber(normalizedMatric),
      surnameProvided: Boolean(cleanSurname),
      codeFormatValid: isValidActivationCodeFormat(normalizedCode),
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  const { data: student, error: studentErr } = await supabase
    .from('students')
    .select(
      'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
    )
    .eq('matric_number', normalizedMatric)
    .maybeSingle();

  if (studentErr) {
    logError('auth-student-verify-code', 'STUDENT_QUERY_FAILED', studentErr, {
      requestId,
      matricNumber: normalizedMatric,
      codeType,
    });
    return { ok: false as const, status: 500, error: genericError };
  }

  if (!student) {
    logWarn('auth-student-verify-code', 'STUDENT_NOT_FOUND', {
      requestId,
      ip,
      matricNumber: normalizedMatric,
      codeType,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      outcome: 'FAILED',
      summary: `${codeType} verification failed: matric ${normalizedMatric} was not found in student registry.`,
      details: { reason: 'STUDENT_NOT_FOUND', matricNumber: normalizedMatric, codeType },
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  if (normalizeSurname(student.surname) !== cleanSurname) {
    logWarn('auth-student-verify-code', 'SURNAME_MISMATCH', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      codeType,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'FAILED',
      summary: `${codeType} verification failed for ${normalizedMatric}: surname did not match registry record.`,
      details: { reason: 'SURNAME_MISMATCH', matricNumber: normalizedMatric, codeType },
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
    logWarn('auth-student-verify-code', 'DEPARTMENT_OR_LEVEL_INELIGIBLE', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      department: student.department,
      level: student.level,
      codeType,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `${codeType} verification denied for ${normalizedMatric}: ineligible department (${student.department}) or level (${student.level}).`,
      details: {
        reason: 'DEPARTMENT_OR_LEVEL_INELIGIBLE',
        matricNumber: normalizedMatric,
        department: student.department,
        level: student.level,
        codeType,
      },
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  // Initial activation requires approved PAID dues; password recovery for an already-activated
  // student works whenever the administrator has issued a single-use RECOVERY code.
  if (codeType === 'ACTIVATION' && student.payment_status !== 'PAID') {
    logWarn('auth-student-verify-code', 'CLASS_DUES_NOT_PAID', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      paymentStatus: student.payment_status,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Activation denied for ${normalizedMatric}: class dues status is ${student.payment_status}.`,
      details: {
        reason: 'CLASS_DUES_NOT_PAID',
        matricNumber: normalizedMatric,
        paymentStatus: student.payment_status,
      },
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  if (codeType === 'ACTIVATION' && student.activation_status !== 'NOT_ACTIVATED') {
    logWarn('auth-student-verify-code', 'ALREADY_ACTIVATED_OR_SUSPENDED', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      activationStatus: student.activation_status,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Activation denied for ${normalizedMatric}: account is already ${student.activation_status}.`,
      details: {
        reason: 'ALREADY_ACTIVATED_OR_SUSPENDED',
        matricNumber: normalizedMatric,
        activationStatus: student.activation_status,
      },
    });
    return {
      ok: false as const,
      status: 400,
      error:
        student.activation_status === 'ACTIVATED'
          ? 'This account is already activated. Sign in with your password or ask your administrator for a recovery code.'
          : genericError,
    };
  }

  if (codeType === 'RECOVERY' && student.activation_status !== 'ACTIVATED') {
    const reason =
      student.activation_status === 'SUSPENDED'
        ? 'ACCOUNT_SUSPENDED_FOR_RECOVERY'
        : 'NOT_ACTIVATED_FOR_RECOVERY';
    logWarn('auth-student-verify-code', reason, {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      activationStatus: student.activation_status,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `Password recovery denied for ${normalizedMatric}: account status is ${student.activation_status}.`,
      details: {
        reason,
        matricNumber: normalizedMatric,
        activationStatus: student.activation_status,
      },
    });
    return {
      ok: false as const,
      status: student.activation_status === 'SUSPENDED' ? 403 : 400,
      error:
        student.activation_status === 'SUSPENDED'
          ? 'This student account is suspended. Contact your class administrator before resetting your password.'
          : 'This student account has not been activated yet. Use Verify & Activate with your activation code to create your initial password.',
    };
  }

  const { data: codeRecord, error: codeErr } = await supabase
    .from('activation_codes')
    .select('id, code_hash, expires_at, failed_attempts')
    .eq('student_id', student.id)
    .eq('code_type', codeType)
    .is('used_at', null)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (codeErr) {
    logError('auth-student-verify-code', 'CODE_LOOKUP_FAILED', codeErr, {
      requestId,
      studentId: student.id,
      matricNumber: normalizedMatric,
      codeType,
    });
    return { ok: false as const, status: 500, error: genericError };
  }

  if (!codeRecord) {
    logWarn('auth-student-verify-code', 'NO_UNUSED_CODE_FOUND', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      codeType,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'student',
      targetId: student.id,
      outcome: 'DENIED',
      summary: `${codeType} verification failed for ${normalizedMatric}: no active unused ${codeType.toLowerCase()} code exists.`,
      details: { reason: 'NO_UNUSED_CODE_FOUND', matricNumber: normalizedMatric, codeType },
    });
    return {
      ok: false as const,
      status: 400,
      error:
        codeType === 'RECOVERY'
          ? 'No active password recovery code was found for this student. Ask your administrator to click Recovery Code to issue a fresh CCE-XXXX-XXX code.'
          : genericError,
    };
  }

  if (new Date(codeRecord.expires_at).getTime() <= Date.now()) {
    logWarn('auth-student-verify-code', 'CODE_EXPIRED', {
      requestId,
      ip,
      studentId: student.id,
      codeId: codeRecord.id,
      expiresAt: codeRecord.expires_at,
      codeType,
    });
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: failAuditAction,
      targetType: 'activation_code',
      targetId: codeRecord.id,
      outcome: 'DENIED',
      summary: `${codeType} verification failed for ${normalizedMatric}: code expired at ${codeRecord.expires_at}.`,
      details: {
        reason: 'CODE_EXPIRED',
        matricNumber: normalizedMatric,
        codeType,
        expiresAt: codeRecord.expires_at,
      },
    });
    return { ok: false as const, status: 400, error: genericError };
  }

  const suppliedHash = hashActivationCode(normalizedCode);
  if (!safeStringEqual(suppliedHash, codeRecord.code_hash)) {
    const nextAttempts = (codeRecord.failed_attempts || 0) + 1;
    const autoRevoked = nextAttempts >= MAX_ACTIVATION_FAILED_ATTEMPTS;
    const updateFields: Record<string, unknown> = { failed_attempts: nextAttempts };
    if (autoRevoked) {
      updateFields.revoked_at = new Date().toISOString();
    }
    const { error: updateErr } = await supabase
      .from('activation_codes')
      .update(updateFields)
      .eq('id', codeRecord.id);

    if (updateErr) {
      logError('auth-student-verify-code', 'FAILED_ATTEMPT_UPDATE_ERROR', updateErr, {
        requestId,
        codeId: codeRecord.id,
      });
    }

    logWarn('auth-student-verify-code', autoRevoked ? 'CODE_AUTO_REVOKED' : 'CODE_HASH_MISMATCH', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: normalizedMatric,
      codeId: codeRecord.id,
      codeType,
      failedAttempts: nextAttempts,
      autoRevoked,
    });

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: null,
      action: autoRevoked ? 'ACTIVATION_CODE_AUTO_REVOKED' : failAuditAction,
      targetType: 'activation_code',
      targetId: codeRecord.id,
      outcome: autoRevoked ? 'REVOKED' : 'FAILED',
      summary: `${codeType} code verification failed for ${normalizedMatric} (attempt ${nextAttempts}/${MAX_ACTIVATION_FAILED_ATTEMPTS}${autoRevoked ? ' — code auto-revoked' : ''}).`,
      details: {
        reason: 'CODE_HASH_MISMATCH',
        matricNumber: normalizedMatric,
        codeType,
        failedAttempts: nextAttempts,
        autoRevoked,
      },
    });

    return {
      ok: false as const,
      status: 400,
      error: autoRevoked
        ? codeType === 'RECOVERY'
          ? 'This recovery code has been revoked after 5 failed attempts. Ask your class administrator to generate a new Recovery Code.'
          : 'This activation code has been revoked after 5 failed attempts. Ask your class administrator to click Revoke & Replace to issue a new code.'
        : genericError,
    };
  }

  logInfo('auth-student-verify-code', 'CODE_VERIFIED', {
    requestId,
    ip,
    studentId: student.id,
    matricNumber: normalizedMatric,
    codeId: codeRecord.id,
    codeType,
  });

  return { ok: true as const, student, codeRecord };
}

/**
 * Separate Administrator Login: verifies Username + Matriculation Number + Surname +
 * Server-stored Administrator Activation Code, with rate limiting & temporary lockout.
 */
router.post('/admin/login', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();

  if (!supabaseAdmin || !supabasePublic) {
    const envStatus = getEnvStatus();
    logError('auth-admin-login', 'SUPABASE_UNCONFIGURED', new Error('Supabase clients unavailable'), {
      requestId,
      ip,
      missingVars: envStatus.missingVars,
    });
    res.status(500).json({
      error: 'Database authentication is not configured yet. Please complete Supabase setup first.',
      requestId,
    });
    return;
  }

  const { username, matricNumber, surname, adminActivationCode } = req.body || {};
  if (
    typeof username !== 'string' ||
    typeof matricNumber !== 'string' ||
    typeof surname !== 'string' ||
    typeof adminActivationCode !== 'string' ||
    !username.trim() ||
    !matricNumber.trim() ||
    !surname.trim() ||
    !adminActivationCode.trim()
  ) {
    logWarn('auth-admin-login', 'MISSING_CREDENTIALS', { requestId, ip });
    res.status(400).json({
      error: 'Username, matriculation number, surname, and administrator activation code are all required.',
      requestId,
    });
    return;
  }

  const cleanUsername = username.trim();
  const cleanMatric = normalizeMatricNumber(matricNumber);
  const cleanSurname = normalizeSurname(surname);
  const cleanAdminCode = adminActivationCode.trim();

  if (!isValidCceMatricNumber(cleanMatric)) {
    logWarn('auth-admin-login', 'INVALID_MATRIC_FORMAT', {
      requestId,
      ip,
      username: cleanUsername,
      matricNumber: cleanMatric,
    });
    res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR, requestId });
    return;
  }

  try {
    const { data: adminProfile, error: profileErr } = await supabaseAdmin
      .from('profiles')
      .select(
        'id, role, username, first_name, surname, matric_number, admin_code_hash, failed_login_attempts, locked_until, is_active',
      )
      .eq('role', 'admin')
      .ilike('username', cleanUsername.replace(/[\\%_]/g, (m) => `\\${m}`))
      .maybeSingle();

    if (profileErr) {
      logError('auth-admin-login', 'PROFILE_QUERY_FAILED', profileErr, {
        requestId,
        ip,
        username: cleanUsername,
      });
      res.status(500).json({ error: 'Unable to sign in right now. Please try again.', requestId });
      return;
    }

    if (!adminProfile || !adminProfile.is_active) {
      logWarn('auth-admin-login', 'ADMIN_NOT_FOUND_OR_INACTIVE', {
        requestId,
        ip,
        username: cleanUsername,
        matricNumber: cleanMatric,
        profileFound: Boolean(adminProfile),
        isActive: adminProfile?.is_active ?? null,
      });
      res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR, requestId });
      return;
    }

    if (adminProfile.locked_until && new Date(adminProfile.locked_until).getTime() > Date.now()) {
      logWarn('auth-admin-login', 'ACCOUNT_LOCKED', {
        requestId,
        ip,
        adminId: adminProfile.id,
        username: adminProfile.username,
        lockedUntil: adminProfile.locked_until,
      });
      res.status(429).json({
        error: `Administrator login is temporarily locked due to repeated failed attempts. Try again after ${new Date(adminProfile.locked_until).toLocaleTimeString('en-NG')}.`,
        requestId,
      });
      return;
    }

    const recordFailedAttempt = async (reason: string) => {
      const nextAttempts = (adminProfile.failed_login_attempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_ADMIN_FAILED_LOGIN_ATTEMPTS;
      const lockedUntil = shouldLock
        ? new Date(Date.now() + ADMIN_LOCKOUT_MINUTES * 60 * 1000).toISOString()
        : null;

      await supabaseAdmin
        .from('profiles')
        .update({
          failed_login_attempts: nextAttempts,
          locked_until: lockedUntil,
          updated_at: new Date().toISOString(),
        })
        .eq('id', adminProfile.id);

      logWarn('auth-admin-login', shouldLock ? 'ADMIN_LOGIN_LOCKED' : 'ADMIN_LOGIN_FAILED', {
        requestId,
        ip,
        adminId: adminProfile.id,
        username: adminProfile.username,
        reason,
        attempts: nextAttempts,
        lockedUntil,
      });

      await writeDetailedAuditLog(supabaseAdmin, {
        req,
        actorId: adminProfile.id,
        action: shouldLock ? 'ADMIN_LOGIN_LOCKED' : 'ADMIN_LOGIN_FAILED',
        targetType: 'profile',
        targetId: adminProfile.id,
        outcome: shouldLock ? 'LOCKED' : 'FAILED',
        summary: `Administrator login ${shouldLock ? 'locked' : 'failed'} for ${adminProfile.username} (${reason}, attempt ${nextAttempts}/${MAX_ADMIN_FAILED_LOGIN_ATTEMPTS}).`,
        details: {
          username: adminProfile.username,
          reason,
          attempts: nextAttempts,
          lockedUntil,
        },
      });

      if (shouldLock) {
        res.status(429).json({
          error: `Too many failed login attempts. Administrator access is locked for ${ADMIN_LOCKOUT_MINUTES} minutes.`,
          requestId,
        });
      } else {
        res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR, requestId });
      }
    };

    if (normalizeMatricNumber(adminProfile.matric_number || '') !== cleanMatric) {
      await recordFailedAttempt('MATRIC_NUMBER_MISMATCH');
      return;
    }

    if (normalizeSurname(adminProfile.surname || '') !== cleanSurname) {
      await recordFailedAttempt('SURNAME_MISMATCH');
      return;
    }

    const cfg = getEnvConfig();
    let codeMatches = false;
    if (adminProfile.admin_code_hash) {
      codeMatches = safeStringEqual(
        hashAdminActivationCode(cleanAdminCode),
        adminProfile.admin_code_hash,
      );
    } else if (cfg.adminActivationCode) {
      codeMatches = safeStringEqual(cleanAdminCode, cfg.adminActivationCode);
    }

    if (!codeMatches) {
      await recordFailedAttempt('ADMIN_ACTIVATION_CODE_MISMATCH');
      return;
    }

    const { data: authUserData, error: authUserErr } = await supabaseAdmin.auth.admin.getUserById(
      adminProfile.id,
    );
    if (authUserErr || !authUserData.user?.email) {
      logError('auth-admin-login', 'ADMIN_AUTH_USER_LOOKUP_FAILED', authUserErr || new Error('Missing user email'), {
        requestId,
        adminId: adminProfile.id,
      });
      res.status(500).json({ error: 'Administrator auth identity could not be resolved.', requestId });
      return;
    }

    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: authUserData.user.email,
    });

    if (linkErr || !linkData?.properties?.hashed_token) {
      logError('auth-admin-login', 'ADMIN_MAGICLINK_FAILED', linkErr || new Error('No hashed_token returned'), {
        requestId,
        adminId: adminProfile.id,
      });
      res.status(500).json({ error: 'Unable to issue administrator session.', requestId });
      return;
    }

    const { data: otpData, error: otpErr } = await supabasePublic.auth.verifyOtp({
      token_hash: linkData.properties.hashed_token,
      type: 'magiclink',
    });

    if (otpErr || !otpData.session) {
      logError('auth-admin-login', 'ADMIN_VERIFY_OTP_FAILED', otpErr || new Error('No session returned'), {
        requestId,
        adminId: adminProfile.id,
      });
      res.status(500).json({ error: 'Unable to verify administrator session token.', requestId });
      return;
    }

    await supabaseAdmin
      .from('profiles')
      .update({
        failed_login_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', adminProfile.id);

    await writeDetailedAuditLog(supabaseAdmin, {
      req,
      actorId: adminProfile.id,
      action: 'ADMIN_LOGIN',
      targetType: 'profile',
      targetId: adminProfile.id,
      outcome: 'SUCCESS',
      summary: `Administrator ${adminProfile.username} (${adminProfile.first_name} ${adminProfile.surname}, ${adminProfile.matric_number}) signed in.`,
      details: {
        username: adminProfile.username,
        matric_number: adminProfile.matric_number,
        first_name: adminProfile.first_name,
        surname: adminProfile.surname,
      },
    });

    logInfo('auth-admin-login', 'ADMIN_LOGIN_SUCCESS', {
      requestId,
      ip,
      adminId: adminProfile.id,
      username: adminProfile.username,
    });

    res.json({
      accessToken: otpData.session.access_token,
      user: {
        id: adminProfile.id,
        email: authUserData.user.email,
        role: 'admin',
        username: adminProfile.username,
        firstName: adminProfile.first_name,
        surname: adminProfile.surname,
        matricNumber: adminProfile.matric_number,
      },
    });
  } catch (err) {
    logError('auth-admin-login', 'UNHANDLED_EXCEPTION', err, {
      requestId,
      ip,
      username: cleanUsername,
    });
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.', requestId });
  }
});

// Step 1 of Student Verification: verify Matriculation Number + Normalized Surname against uploaded registry
router.post('/student/activate/verify-identity', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const { matricNumber, surname } = req.body || {};
  if (typeof matricNumber !== 'string' || typeof surname !== 'string') {
    logWarn('auth-student-verify-identity', 'INVALID_BODY_TYPES', {
      requestId,
      ip: getClientIp(req),
    });
    res.status(400).json({ error: GENERIC_STUDENT_VERIFY_ERROR, requestId });
    return;
  }

  const result = await verifyStudentIdentityRecord(req, matricNumber, surname);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, requestId });
    return;
  }

  res.json({
    eligible: true,
    studentPreview: {
      firstName: result.student.first_name,
      department: result.student.department,
      level: result.student.level,
    },
    requestId,
  });
});

// Step 2 of Student Verification: verify single-use CCE-XXXX-XXX activation code
router.post('/student/activate/verify', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const { matricNumber, surname, activationCode } = req.body || {};
  if (
    typeof matricNumber !== 'string' ||
    typeof surname !== 'string' ||
    typeof activationCode !== 'string'
  ) {
    logWarn('auth-student-verify-code', 'INVALID_BODY_TYPES', {
      requestId,
      ip: getClientIp(req),
    });
    res.status(400).json({ error: GENERIC_ACTIVATION_ERROR, requestId });
    return;
  }

  const result = await verifyActivationEligibility(
    req,
    matricNumber,
    surname,
    activationCode,
    'ACTIVATION',
  );
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, requestId });
    return;
  }

  res.json({
    verified: true,
    studentPreview: {
      firstName: result.student.first_name,
      department: result.student.department,
      level: result.student.level,
    },
    requestId,
  });
});

// Step 3 of Student Activation: create Supabase Auth account, link student record, burn code atomically
router.post('/student/activate/complete', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();

  if (!supabaseAdmin) {
    logError('auth-student-activate-complete', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
      requestId,
      ip,
    });
    res.status(500).json({
      error: 'Student activation is temporarily unavailable. Please contact your class administrator.',
      requestId,
    });
    return;
  }

  const { matricNumber, surname, activationCode, password, recoveryEmail } = req.body || {};
  if (
    typeof matricNumber !== 'string' ||
    typeof surname !== 'string' ||
    typeof activationCode !== 'string' ||
    typeof password !== 'string'
  ) {
    logWarn('auth-student-activate-complete', 'MISSING_REQUIRED_FIELDS', { requestId, ip });
    res.status(400).json({ error: 'All required activation fields must be provided.', requestId });
    return;
  }

  if (password.length < 8) {
    logWarn('auth-student-activate-complete', 'PASSWORD_TOO_SHORT', {
      requestId,
      ip,
      matricNumber: normalizeMatricNumber(matricNumber),
    });
    res.status(400).json({ error: 'Password must be at least 8 characters long.', requestId });
    return;
  }

  let cleanRecoveryEmail: string | null = null;
  if (typeof recoveryEmail === 'string' && recoveryEmail.trim()) {
    const trimmedEmail = recoveryEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      res.status(400).json({ error: 'Recovery email format is invalid.', requestId });
      return;
    }
    cleanRecoveryEmail = trimmedEmail;
  }

  const verification = await verifyActivationEligibility(
    req,
    matricNumber,
    surname,
    activationCode,
    'ACTIVATION',
  );
  if (!verification.ok) {
    res.status(verification.status).json({ error: verification.error, requestId });
    return;
  }

  const { student, codeRecord } = verification;

  const usedTimestamp = new Date().toISOString();
  const { data: claimedCode, error: claimError } = await supabaseAdmin
    .from('activation_codes')
    .update({ used_at: usedTimestamp })
    .eq('id', codeRecord.id)
    .is('used_at', null)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle();

  if (claimError || !claimedCode) {
    logError('auth-student-activate-complete', 'CODE_CLAIM_FAILED', claimError || new Error('Code already claimed'), {
      requestId,
      studentId: student.id,
      codeId: codeRecord.id,
    });
    res.status(400).json({ error: GENERIC_ACTIVATION_ERROR, requestId });
    return;
  }

  const internalEmail = buildInternalStudentEmail(student.matric_number);
  let createdFreshAuthUser = false;
  let targetUserId: string | null = null;
  let targetEmail = internalEmail;

  try {
    const userMetadata = {
      role: 'student',
      matric_number: student.matric_number,
      first_name: student.first_name,
      surname: student.surname,
    };

    const { data: createdAuth, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email: internalEmail,
      password,
      email_confirm: true,
      user_metadata: userMetadata,
    });

    if (authErr) {
      const msg = (authErr.message || '').toLowerCase();
      if (msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
        logWarn('auth-student-activate-complete', 'ORPHAN_AUTH_CLEANUP_ATTEMPT', {
          requestId,
          studentId: student.id,
          matricNumber: student.matric_number,
          internalEmail,
        });

        const existingAuthUser = await findAuthUserByEmail(supabaseAdmin, internalEmail);
        if (existingAuthUser) {
          const { data: linkedOtherStudent } = await supabaseAdmin
            .from('students')
            .select('id')
            .eq('user_id', existingAuthUser.id)
            .neq('id', student.id)
            .maybeSingle();

          if (!linkedOtherStudent) {
            // Re-use & reset the unlinked auth identity so password + email confirmation are guaranteed fresh
            const { data: updatedAuth, error: reuseErr } =
              await supabaseAdmin.auth.admin.updateUserById(existingAuthUser.id, {
                password,
                email_confirm: true,
                user_metadata: userMetadata,
              });

            if (!reuseErr && updatedAuth.user) {
              targetUserId = updatedAuth.user.id;
              targetEmail = updatedAuth.user.email || internalEmail;
            } else {
              logError(
                'auth-student-activate-complete',
                'AUTH_REUSE_UPDATE_FAILED',
                reuseErr || new Error('No user returned'),
                { requestId, studentId: student.id, matricNumber: student.matric_number },
              );
              await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
              res.status(isPasswordPolicyError(reuseErr) ? 400 : 500).json({
                error: isPasswordPolicyError(reuseErr)
                  ? PASSWORD_POLICY_HELP
                  : 'Unable to activate student account right now.',
                requestId,
              });
              return;
            }
          }
        }
      }

      if (!targetUserId) {
        logError('auth-student-activate-complete', 'AUTH_CREATE_USER_FAILED', authErr, {
          requestId,
          studentId: student.id,
          matricNumber: student.matric_number,
          internalEmail,
        });
        await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
        res.status(400).json({
          error: isPasswordPolicyError(authErr)
            ? PASSWORD_POLICY_HELP
            : 'Unable to activate student account right now.',
          requestId,
        });
        return;
      }
    } else if (createdAuth.user) {
      targetUserId = createdAuth.user.id;
      targetEmail = createdAuth.user.email || internalEmail;
      createdFreshAuthUser = true;
    }

    if (!targetUserId) {
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({ error: 'Unable to create student auth identity.', requestId });
      return;
    }

    const { error: profileErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: targetUserId,
        role: 'student',
        first_name: student.first_name,
        surname: student.surname,
        matric_number: student.matric_number,
        recovery_email: cleanRecoveryEmail,
        is_active: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );

    if (profileErr) {
      logError('auth-student-activate-complete', 'PROFILE_UPSERT_FAILED', profileErr, {
        requestId,
        studentId: student.id,
        authUserId: targetUserId,
        matricNumber: student.matric_number,
      });
      if (createdFreshAuthUser) {
        await supabaseAdmin.auth.admin.deleteUser(targetUserId).catch(() => {});
      }
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({ error: 'Unable to finish creating student profile.', requestId });
      return;
    }

    const { error: studentUpdateErr } = await supabaseAdmin
      .from('students')
      .update({
        user_id: targetUserId,
        activation_status: 'ACTIVATED',
        updated_at: new Date().toISOString(),
      })
      .eq('id', student.id);

    if (studentUpdateErr) {
      logError('auth-student-activate-complete', 'STUDENT_STATUS_UPDATE_FAILED', studentUpdateErr, {
        requestId,
        studentId: student.id,
        authUserId: targetUserId,
      });
      if (createdFreshAuthUser) {
        await supabaseAdmin.from('profiles').delete().eq('id', targetUserId);
        await supabaseAdmin.auth.admin.deleteUser(targetUserId).catch(() => {});
      }
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({ error: 'Unable to link student activation record. Please retry.', requestId });
      return;
    }

    // Confirm immediately that Supabase Auth accepts the saved password for login
    let verifyLogin = await verifyPasswordSignInWorks(supabaseAdmin, supabasePublic, targetEmail, password);
    if (!verifyLogin.ok) {
      logWarn('auth-student-activate-complete', 'POST_CREATE_SIGNIN_VERIFY_RETRY', {
        requestId,
        studentId: student.id,
        userId: targetUserId,
        error: (verifyLogin as { errorMessage?: string }).errorMessage,
      });
      await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
        password,
        email_confirm: true,
      });
      verifyLogin = await verifyPasswordSignInWorks(supabaseAdmin, supabasePublic, targetEmail, password);
    }

    if (!verifyLogin.ok) {
      logError(
        'auth-student-activate-complete',
        'POST_CREATE_SIGNIN_VERIFY_FAILED',
        new Error((verifyLogin as { errorMessage?: string }).errorMessage),
        {
          requestId,
          studentId: student.id,
          userId: targetUserId,
          matricNumber: student.matric_number,
        },
      );
      await supabaseAdmin
        .from('students')
        .update({ user_id: null, activation_status: 'NOT_ACTIVATED', updated_at: new Date().toISOString() })
        .eq('id', student.id);
      if (createdFreshAuthUser) {
        await supabaseAdmin.from('profiles').delete().eq('id', targetUserId);
        await supabaseAdmin.auth.admin.deleteUser(targetUserId).catch(() => {});
      }
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({
        error: 'Unable to verify saved password after activation. Please choose a different password and try again.',
        requestId,
      });
      return;
    }

    await writeDetailedAuditLog(supabaseAdmin, {
      req,
      actorId: targetUserId,
      action: 'STUDENT_ACTIVATED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'SUCCESS',
      summary: `Student ${student.first_name} ${student.surname} (${student.matric_number}) activated portal access with single-use code.`,
      details: {
        matric_number: student.matric_number,
        first_name: student.first_name,
        surname: student.surname,
        codeId: codeRecord.id,
        hasRecoveryEmail: Boolean(cleanRecoveryEmail),
      },
    });

    logInfo('auth-student-activate-complete', 'STUDENT_ACTIVATED', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: student.matric_number,
      authUserId: targetUserId,
    });

    res.status(201).json({
      message:
        'Your student account is activated. You can now sign in with your matriculation number and password.',
      requestId,
    });
  } catch (err) {
    logError('auth-student-activate-complete', 'UNHANDLED_EXCEPTION', err, {
      requestId,
      studentId: student.id,
      matricNumber: student.matric_number,
    });
    await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
    res.status(500).json({ error: 'Unexpected error completing activation.', requestId });
  }
});

// Activated Student Login with 12-digit Matriculation Number + Password
router.post('/student/login', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();

  if (!supabaseAdmin || !supabasePublic) {
    logError('auth-student-login', 'SUPABASE_UNCONFIGURED', new Error('Supabase clients unavailable'), {
      requestId,
      ip,
    });
    res.status(500).json({
      error: 'Student sign-in is temporarily unavailable. Please contact your class administrator.',
      requestId,
    });
    return;
  }

  const { matricNumber, password } = req.body || {};
  if (
    typeof matricNumber !== 'string' ||
    typeof password !== 'string' ||
    !matricNumber.trim() ||
    !password
  ) {
    logWarn('auth-student-login', 'MISSING_CREDENTIALS', { requestId, ip });
    res.status(400).json({ error: 'Matriculation number and password are required.', requestId });
    return;
  }

  const cleanMatric = normalizeMatricNumber(matricNumber);
  if (!isValidStudentMatricNumber(cleanMatric)) {
    logWarn('auth-student-login', 'INVALID_MATRIC_FORMAT', {
      requestId,
      ip,
      matricNumber: cleanMatric,
    });
    res.status(401).json({ error: 'Invalid matriculation number or password.', requestId });
    return;
  }

  try {
    // Resolve the student's actual Auth user email from PostgreSQL -> auth.users (mirrors admin login)
    const { data: studentByMatric } = await supabaseAdmin
      .from('students')
      .select(
        'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
      )
      .eq('matric_number', cleanMatric)
      .maybeSingle();

    const { data: profileByMatric } = await supabaseAdmin
      .from('profiles')
      .select('id, role, first_name, surname, matric_number, is_active')
      .eq('matric_number', cleanMatric)
      .eq('role', 'student')
      .maybeSingle();

    if (studentByMatric?.activation_status === 'SUSPENDED' || profileByMatric?.is_active === false) {
      logWarn('auth-student-login', 'ACCOUNT_SUSPENDED', {
        requestId,
        ip,
        matricNumber: cleanMatric,
        studentId: studentByMatric?.id ?? null,
      });
      await writeDetailedAuditLog(supabaseAdmin, {
        req,
        actorId: profileByMatric?.id ?? studentByMatric?.user_id ?? null,
        action: 'STUDENT_LOGIN_FAILED',
        targetType: 'student',
        targetId: studentByMatric?.id ?? null,
        outcome: 'DENIED',
        summary: `Student sign-in blocked for ${cleanMatric}: account is suspended or inactive.`,
        details: { reason: 'ACCOUNT_SUSPENDED', matricNumber: cleanMatric },
      });
      res.status(401).json({
        error: 'This student account is suspended or not active. Contact your class administrator.',
        requestId,
      });
      return;
    }

    const resolvedUserId = studentByMatric?.user_id || profileByMatric?.id || null;
    let loginEmail = buildInternalStudentEmail(cleanMatric);

    if (resolvedUserId) {
      const { data: authUserData } = await supabaseAdmin.auth.admin.getUserById(resolvedUserId);
      if (authUserData?.user?.email) {
        loginEmail = authUserData.user.email;
        if (!authUserData.user.email_confirmed_at) {
          await supabaseAdmin.auth.admin
            .updateUserById(resolvedUserId, { email_confirm: true })
            .catch(() => {});
        }
      }
      if (
        studentByMatric &&
        studentByMatric.activation_status === 'ACTIVATED' &&
        !studentByMatric.user_id &&
        profileByMatric?.id
      ) {
        await supabaseAdmin
          .from('students')
          .update({ user_id: profileByMatric.id, updated_at: new Date().toISOString() })
          .eq('id', studentByMatric.id);
      }
    }

    const { data, error } = await supabasePublic.auth.signInWithPassword({
      email: loginEmail,
      password,
    });

    if (error || !data.user || !data.session) {
      const reason = !studentByMatric
        ? 'STUDENT_NOT_FOUND'
        : studentByMatric.activation_status !== 'ACTIVATED'
          ? 'ACCOUNT_NOT_ACTIVATED'
          : !resolvedUserId
            ? 'AUTH_USER_NOT_LINKED'
            : 'INVALID_PASSWORD';

      logWarn('auth-student-login', 'LOGIN_FAILED', {
        requestId,
        ip,
        matricNumber: cleanMatric,
        reason,
        supabaseAuthError: error?.message || 'No session returned',
      });

      await writeDetailedAuditLog(supabaseAdmin, {
        req,
        actorId: resolvedUserId,
        action: 'STUDENT_LOGIN_FAILED',
        targetType: 'student',
        targetId: studentByMatric?.id ?? null,
        outcome: 'FAILED',
        summary: `Student login failed for ${cleanMatric} (${reason}).`,
        details: {
          reason,
          matricNumber: cleanMatric,
          activationStatus: studentByMatric?.activation_status ?? null,
        },
      });

      res.status(401).json({ error: 'Invalid matriculation number or password.', requestId });
      return;
    }

    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('profiles')
      .select('id, role, first_name, surname, matric_number, is_active')
      .eq('id', data.user.id)
      .maybeSingle();

    let { data: student, error: studentErr } = await supabaseAdmin
      .from('students')
      .select(
        'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
      )
      .eq('user_id', data.user.id)
      .maybeSingle();

    if (!student && studentByMatric && studentByMatric.matric_number === cleanMatric) {
      const { data: repaired } = await supabaseAdmin
        .from('students')
        .update({ user_id: data.user.id, updated_at: new Date().toISOString() })
        .eq('id', studentByMatric.id)
        .select(
          'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
        )
        .maybeSingle();
      student = repaired || student;
    }

    if (profileErr || studentErr) {
      logError('auth-student-login', 'PROFILE_OR_STUDENT_QUERY_FAILED', profileErr || studentErr, {
        requestId,
        userId: data.user.id,
        matricNumber: cleanMatric,
      });
    }

    if (
      !profile ||
      profile.role !== 'student' ||
      !profile.is_active ||
      !student ||
      student.activation_status !== 'ACTIVATED'
    ) {
      logWarn('auth-student-login', 'ACCOUNT_SUSPENDED_OR_INACTIVE', {
        requestId,
        ip,
        userId: data.user.id,
        matricNumber: cleanMatric,
        profileRole: profile?.role ?? null,
        profileActive: profile?.is_active ?? null,
        studentActivationStatus: student?.activation_status ?? null,
      });
      await supabaseAdmin.auth.admin.signOut(data.session.access_token).catch(() => {});
      res.status(401).json({
        error: 'This student account is suspended or not active. Contact your class administrator.',
        requestId,
      });
      return;
    }

    logInfo('auth-student-login', 'STUDENT_LOGIN_SUCCESS', {
      requestId,
      ip,
      userId: profile.id,
      matricNumber: cleanMatric,
    });

    res.json({
      accessToken: data.session.access_token,
      user: {
        id: profile.id,
        email: loginEmail,
        role: 'student',
        firstName: profile.first_name,
        surname: profile.surname,
        matricNumber: profile.matric_number,
      },
      student,
    });
  } catch (err) {
    logError('auth-student-login', 'UNHANDLED_EXCEPTION', err, {
      requestId,
      ip,
      matricNumber: cleanMatric,
    });
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.', requestId });
  }
});

// Admin-assisted single-use password recovery
router.post('/student/recover', authRateLimiter, async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();

  if (!supabaseAdmin) {
    logError('auth-student-recover', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
      requestId,
      ip,
    });
    res.status(500).json({
      error: 'Password recovery is temporarily unavailable. Please contact your class administrator.',
      requestId,
    });
    return;
  }

  const { matricNumber, surname, recoveryCode, newPassword } = req.body || {};
  if (
    typeof matricNumber !== 'string' ||
    typeof surname !== 'string' ||
    typeof recoveryCode !== 'string' ||
    typeof newPassword !== 'string'
  ) {
    logWarn('auth-student-recover', 'MISSING_FIELDS', { requestId, ip });
    res.status(400).json({ error: 'All recovery fields are required.', requestId });
    return;
  }

  if (newPassword.length < 8) {
    logWarn('auth-student-recover', 'PASSWORD_TOO_SHORT', { requestId, ip });
    res.status(400).json({ error: 'New password must be at least 8 characters long.', requestId });
    return;
  }

  const verification = await verifyActivationEligibility(
    req,
    matricNumber,
    surname,
    recoveryCode,
    'RECOVERY',
  );
  if (!verification.ok) {
    res.status(verification.status).json({ error: verification.error, requestId });
    return;
  }

  const { student, codeRecord } = verification;
  const { data: claimedCode, error: claimErr } = await supabaseAdmin
    .from('activation_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('id', codeRecord.id)
    .is('used_at', null)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle();

  if (claimErr || !claimedCode) {
    logError('auth-student-recover', 'RECOVERY_CODE_CLAIM_FAILED', claimErr || new Error('Code claim failed'), {
      requestId,
      studentId: student.id,
      codeId: codeRecord.id,
    });
    res.status(400).json({ error: GENERIC_RECOVERY_ERROR, requestId });
    return;
  }

  const fallbackEmail = buildInternalStudentEmail(student.matric_number);
  let targetUserId: string | null = null;
  let targetEmail = fallbackEmail;

  try {
    // Resolve existing auth user via student.user_id, profiles.matric_number, or auth email
    const candidateIds: string[] = [];
    if (student.user_id) {
      candidateIds.push(student.user_id);
    }
    const { data: profileByMatric } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('matric_number', student.matric_number)
      .eq('role', 'student')
      .maybeSingle();
    if (profileByMatric?.id && !candidateIds.includes(profileByMatric.id)) {
      candidateIds.push(profileByMatric.id);
    }

    for (const candidateId of candidateIds) {
      const { data: authRes } = await supabaseAdmin.auth.admin.getUserById(candidateId);
      if (authRes?.user) {
        targetUserId = authRes.user.id;
        targetEmail = authRes.user.email || fallbackEmail;
        break;
      }
    }

    if (!targetUserId) {
      const byEmail = await findAuthUserByEmail(supabaseAdmin, fallbackEmail);
      if (byEmail) {
        targetUserId = byEmail.id;
        targetEmail = byEmail.email || fallbackEmail;
      }
    }

    const userMetadata = {
      role: 'student',
      matric_number: student.matric_number,
      first_name: student.first_name,
      surname: student.surname,
    };

    if (targetUserId) {
      const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
        password: newPassword,
        email_confirm: true,
        user_metadata: userMetadata,
      });

      if (updateErr) {
        logError('auth-student-recover', 'PASSWORD_UPDATE_FAILED', updateErr, {
          requestId,
          studentId: student.id,
          userId: targetUserId,
        });
        await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
        res.status(isPasswordPolicyError(updateErr) ? 400 : 500).json({
          error: isPasswordPolicyError(updateErr)
            ? PASSWORD_POLICY_HELP
            : 'Unable to reset password right now.',
          requestId,
        });
        return;
      }
    } else {
      // Self-heal missing Auth identity for an ACTIVATED student
      const { data: createdAuth, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email: fallbackEmail,
        password: newPassword,
        email_confirm: true,
        user_metadata: userMetadata,
      });
      if (createErr || !createdAuth.user) {
        logError(
          'auth-student-recover',
          'RECREATE_AUTH_USER_FAILED',
          createErr || new Error('No auth user created'),
          { requestId, studentId: student.id, matricNumber: student.matric_number },
        );
        await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
        res.status(isPasswordPolicyError(createErr) ? 400 : 500).json({
          error: isPasswordPolicyError(createErr)
            ? PASSWORD_POLICY_HELP
            : 'Unable to reset password right now.',
          requestId,
        });
        return;
      }
      targetUserId = createdAuth.user.id;
      targetEmail = createdAuth.user.email || fallbackEmail;
    }

    const { error: profileSyncErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: targetUserId,
        role: 'student',
        first_name: student.first_name,
        surname: student.surname,
        matric_number: student.matric_number,
        is_active: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );

    if (profileSyncErr) {
      logError('auth-student-recover', 'PROFILE_SYNC_FAILED', profileSyncErr, {
        requestId,
        studentId: student.id,
        userId: targetUserId,
      });
    }

    if (student.user_id !== targetUserId) {
      await supabaseAdmin
        .from('students')
        .update({ user_id: targetUserId, updated_at: new Date().toISOString() })
        .eq('id', student.id);
    }

    // Confirm immediately that the updated password signs in cleanly
    const verifyLogin = await verifyPasswordSignInWorks(
      supabaseAdmin,
      supabasePublic,
      targetEmail,
      newPassword,
    );
    if (!verifyLogin.ok) {
      logError(
        'auth-student-recover',
        'POST_RECOVERY_SIGNIN_VERIFY_FAILED',
        new Error((verifyLogin as { errorMessage?: string }).errorMessage),
        {
          requestId,
          studentId: student.id,
          userId: targetUserId,
          matricNumber: student.matric_number,
        },
      );
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({
        error: 'The new password could not be verified after saving. Please try another password.',
        requestId,
      });
      return;
    }

    await writeDetailedAuditLog(supabaseAdmin, {
      req,
      actorId: targetUserId,
      action: 'STUDENT_PASSWORD_RECOVERED',
      targetType: 'student',
      targetId: student.id,
      outcome: 'SUCCESS',
      summary: `Student ${student.first_name} ${student.surname} (${student.matric_number}) completed password recovery.`,
      details: {
        matric_number: student.matric_number,
        codeId: codeRecord.id,
      },
    });

    logInfo('auth-student-recover', 'PASSWORD_RECOVERED', {
      requestId,
      ip,
      studentId: student.id,
      matricNumber: student.matric_number,
    });

    res.json({
      message: 'Password updated successfully. You can now sign in with your new password.',
      requestId,
    });
  } catch (err) {
    logError('auth-student-recover', 'UNHANDLED_EXCEPTION', err, {
      requestId,
      studentId: student.id,
      matricNumber: student.matric_number,
    });
    await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
    res.status(500).json({ error: 'Unexpected error resetting password right now.', requestId });
  }
});

router.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(401).json({ error: 'Not authenticated.', requestId });
    return;
  }

  let studentRecord = null;
  if (req.authUser.role === 'student') {
    const { data, error } = await supabase
      .from('students')
      .select(
        'id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
      )
      .eq('user_id', req.authUser.id)
      .maybeSingle();
    if (error) {
      logError('auth-me', 'STUDENT_LOOKUP_FAILED', error, {
        requestId,
        userId: req.authUser.id,
      });
    }
    studentRecord = data || null;
  }

  res.json({
    user: req.authUser,
    student: studentRecord,
    requestId,
  });
});

router.post('/logout', (req: Request, res: Response) => {
  logInfo('auth-logout', 'USER_SIGNED_OUT', {
    requestId: getRequestId(req),
    ip: getClientIp(req),
  });
  res.json({ ok: true });
});

export default router;
