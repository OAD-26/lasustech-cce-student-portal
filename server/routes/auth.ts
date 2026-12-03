import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { getEnvConfig } from '../config/env.ts';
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

const router = Router();

const GENERIC_STUDENT_VERIFY_ERROR =
  'Verification could not be completed. Confirm your 12-digit matriculation number, surname, and class dues clearance with your administrator.';

const GENERIC_ACTIVATION_ERROR =
  'Unable to verify activation details. Ensure your matriculation number, surname, 100-level class dues approval, and activation code are valid.';

const GENERIC_ADMIN_LOGIN_ERROR =
  'Invalid administrator credentials. All four fields must match an active administrator account.';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyStudentIdentityRecord(matricNumber: string, surname: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    console.error('[auth/student] Supabase environment variables are missing or invalid.');
    return {
      ok: false as const,
      status: 500,
      error: 'Student verification is temporarily unavailable. Please contact your class administrator.',
    };
  }

  const normalizedMatric = normalizeMatricNumber(matricNumber);
  const cleanSurname = normalizeSurname(surname);

  if (!isValidStudentMatricNumber(normalizedMatric) || !cleanSurname) {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  const { data: student, error: studentErr } = await supabase
    .from('students')
    .select(
      'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
    )
    .eq('matric_number', normalizedMatric)
    .maybeSingle();

  if (studentErr || !student) {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (normalizeSurname(student.surname) !== cleanSurname) {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  if (student.payment_status !== 'PAID' || student.activation_status !== 'NOT_ACTIVATED') {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  // Require an active, unused, non-expired activation code issued for this student
  const { data: activeCode } = await supabase
    .from('activation_codes')
    .select('id, expires_at')
    .eq('student_id', student.id)
    .eq('code_type', 'ACTIVATION')
    .is('used_at', null)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!activeCode || new Date(activeCode.expires_at).getTime() <= Date.now()) {
    return { ok: false as const, status: 400, error: GENERIC_STUDENT_VERIFY_ERROR };
  }

  return { ok: true as const, student };
}

async function verifyActivationEligibility(
  matricNumber: string,
  surname: string,
  rawCode: string,
  codeType: 'ACTIVATION' | 'RECOVERY',
) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    console.error('[auth/student] Supabase environment variables are missing or invalid.');
    return {
      ok: false as const,
      status: 500,
      error: 'Student activation is temporarily unavailable. Please contact your class administrator.',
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
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  const { data: student, error: studentErr } = await supabase
    .from('students')
    .select(
      'id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
    )
    .eq('matric_number', normalizedMatric)
    .maybeSingle();

  if (studentErr || !student) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (normalizeSurname(student.surname) !== cleanSurname) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (student.payment_status !== 'PAID') {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (codeType === 'ACTIVATION' && student.activation_status !== 'NOT_ACTIVATED') {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (codeType === 'RECOVERY' && (student.activation_status !== 'ACTIVATED' || !student.user_id)) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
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

  if (codeErr || !codeRecord) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  if (new Date(codeRecord.expires_at).getTime() <= Date.now()) {
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  const suppliedHash = hashActivationCode(normalizedCode);
  if (!safeStringEqual(suppliedHash, codeRecord.code_hash)) {
    const nextAttempts = (codeRecord.failed_attempts || 0) + 1;
    const updateFields: Record<string, unknown> = { failed_attempts: nextAttempts };
    if (nextAttempts >= MAX_ACTIVATION_FAILED_ATTEMPTS) {
      updateFields.revoked_at = new Date().toISOString();
    }
    await supabase.from('activation_codes').update(updateFields).eq('id', codeRecord.id);
    return { ok: false as const, status: 400, error: GENERIC_ACTIVATION_ERROR };
  }

  return { ok: true as const, student, codeRecord };
}

/**
 * Separate Administrator Login: verifies Username + Matriculation Number + Surname +
 * Server-stored Administrator Activation Code, with rate limiting & temporary lockout.
 */
router.post('/admin/login', authRateLimiter, async (req: Request, res: Response) => {
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();

  if (!supabaseAdmin || !supabasePublic) {
    res.status(500).json({
      error: 'Database authentication is not configured yet. Please complete Supabase setup first.',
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
    res.status(400).json({
      error: 'Username, matriculation number, surname, and administrator activation code are all required.',
    });
    return;
  }

  const cleanUsername = username.trim();
  const cleanMatric = normalizeMatricNumber(matricNumber);
  const cleanSurname = normalizeSurname(surname);
  const cleanAdminCode = adminActivationCode.trim();

  if (!isValidCceMatricNumber(cleanMatric)) {
    res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR });
    return;
  }

  try {
    // Look up admin profile explicitly assigned role = 'admin' in PostgreSQL
    const { data: adminProfile, error: profileErr } = await supabaseAdmin
      .from('profiles')
      .select(
        'id, role, username, first_name, surname, matric_number, admin_code_hash, failed_login_attempts, locked_until, is_active',
      )
      .eq('role', 'admin')
      .ilike('username', cleanUsername)
      .maybeSingle();

    if (profileErr || !adminProfile || !adminProfile.is_active) {
      res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR });
      return;
    }

    // Check temporary account lockout
    if (adminProfile.locked_until && new Date(adminProfile.locked_until).getTime() > Date.now()) {
      res.status(429).json({
        error: `Administrator login is temporarily locked due to repeated failed attempts. Try again after ${new Date(adminProfile.locked_until).toLocaleTimeString('en-NG')}.`,
      });
      return;
    }

    const recordFailedAttempt = async () => {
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

      await supabaseAdmin.from('audit_logs').insert({
        actor_id: adminProfile.id,
        action: shouldLock ? 'ADMIN_LOGIN_LOCKED' : 'ADMIN_LOGIN_FAILED',
        target_type: 'profile',
        target_id: adminProfile.id,
        details: { attempts: nextAttempts },
        ip_address: req.ip || null,
      });

      if (shouldLock) {
        res.status(429).json({
          error: `Too many failed login attempts. Administrator access is locked for ${ADMIN_LOCKOUT_MINUTES} minutes.`,
        });
      } else {
        res.status(401).json({ error: GENERIC_ADMIN_LOGIN_ERROR });
      }
    };

    // Verify matriculation number & surname strictly on the server
    if (
      normalizeMatricNumber(adminProfile.matric_number || '') !== cleanMatric ||
      normalizeSurname(adminProfile.surname || '') !== cleanSurname
    ) {
      await recordFailedAttempt();
      return;
    }

    // Verify administrator activation code against server env secret (if set) OR DB hash
    const cfg = getEnvConfig();
    let codeMatches = false;
    if (cfg.adminActivationCode) {
      codeMatches = safeStringEqual(cleanAdminCode, cfg.adminActivationCode);
    } else if (adminProfile.admin_code_hash) {
      codeMatches = safeStringEqual(
        hashAdminActivationCode(cleanAdminCode),
        adminProfile.admin_code_hash,
      );
    }

    if (!codeMatches) {
      await recordFailedAttempt();
      return;
    }

    // Retrieve Supabase Auth user email for this verified admin profile
    const { data: authUserData, error: authUserErr } = await supabaseAdmin.auth.admin.getUserById(
      adminProfile.id,
    );
    if (authUserErr || !authUserData.user?.email) {
      res.status(500).json({ error: 'Administrator auth identity could not be resolved.' });
      return;
    }

    // Mint a genuine Supabase Auth session for this verified admin
    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: authUserData.user.email,
    });

    if (linkErr || !linkData?.properties?.hashed_token) {
      res.status(500).json({ error: 'Unable to issue administrator session.' });
      return;
    }

    const { data: otpData, error: otpErr } = await supabasePublic.auth.verifyOtp({
      token_hash: linkData.properties.hashed_token,
      type: 'magiclink',
    });

    if (otpErr || !otpData.session) {
      res.status(500).json({ error: 'Unable to verify administrator session token.' });
      return;
    }

    // Reset failed attempts on successful login
    await supabaseAdmin
      .from('profiles')
      .update({
        failed_login_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', adminProfile.id);

    await supabaseAdmin.from('audit_logs').insert({
      actor_id: adminProfile.id,
      action: 'ADMIN_LOGIN',
      target_type: 'profile',
      target_id: adminProfile.id,
      details: { username: adminProfile.username, matric_number: adminProfile.matric_number },
      ip_address: req.ip || null,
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
  } catch {
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
});

// Step 1 of Student Verification: verify Matriculation Number + Normalized Surname against uploaded registry
router.post('/student/activate/verify-identity', authRateLimiter, async (req: Request, res: Response) => {
  const { matricNumber, surname } = req.body || {};
  if (typeof matricNumber !== 'string' || typeof surname !== 'string') {
    res.status(400).json({ error: GENERIC_STUDENT_VERIFY_ERROR });
    return;
  }

  const result = await verifyStudentIdentityRecord(matricNumber, surname);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  res.json({
    eligible: true,
    studentPreview: {
      firstName: result.student.first_name,
      department: result.student.department,
      level: result.student.level,
    },
  });
});

// Step 2 of Student Verification: verify single-use CCE-XXXX-XXX activation code
router.post('/student/activate/verify', authRateLimiter, async (req: Request, res: Response) => {
  const { matricNumber, surname, activationCode } = req.body || {};
  if (
    typeof matricNumber !== 'string' ||
    typeof surname !== 'string' ||
    typeof activationCode !== 'string'
  ) {
    res.status(400).json({ error: GENERIC_ACTIVATION_ERROR });
    return;
  }

  const result = await verifyActivationEligibility(matricNumber, surname, activationCode, 'ACTIVATION');
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  res.json({
    verified: true,
    studentPreview: {
      firstName: result.student.first_name,
      department: result.student.department,
      level: result.student.level,
    },
  });
});

// Step 3 of Student Activation: create Supabase Auth account, link student record, burn code atomically
router.post('/student/activate/complete', authRateLimiter, async (req: Request, res: Response) => {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    console.error('[auth/student/complete] Supabase environment variables are missing or invalid.');
    res.status(500).json({
      error: 'Student activation is temporarily unavailable. Please contact your class administrator.',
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
    res.status(400).json({ error: 'All required activation fields must be provided.' });
    return;
  }

  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }

  let cleanRecoveryEmail: string | null = null;
  if (typeof recoveryEmail === 'string' && recoveryEmail.trim()) {
    const trimmedEmail = recoveryEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      res.status(400).json({ error: 'Recovery email format is invalid.' });
      return;
    }
    cleanRecoveryEmail = trimmedEmail;
  }

  const verification = await verifyActivationEligibility(
    matricNumber,
    surname,
    activationCode,
    'ACTIVATION',
  );
  if (!verification.ok) {
    res.status(verification.status).json({ error: verification.error });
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
    res.status(400).json({ error: GENERIC_ACTIVATION_ERROR });
    return;
  }

  const internalEmail = buildInternalStudentEmail(student.matric_number);

  try {
    const { data: createdAuth, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email: internalEmail,
      password,
      email_confirm: true,
      user_metadata: {
        role: 'student',
        matric_number: student.matric_number,
        first_name: student.first_name,
        surname: student.surname,
      },
    });

    if (authErr || !createdAuth.user) {
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(400).json({ error: 'Unable to activate student account right now.' });
      return;
    }

    const { error: profileErr } = await supabaseAdmin.from('profiles').insert({
      id: createdAuth.user.id,
      role: 'student',
      first_name: student.first_name,
      surname: student.surname,
      matric_number: student.matric_number,
      recovery_email: cleanRecoveryEmail,
      is_active: true,
    });

    if (profileErr) {
      await supabaseAdmin.auth.admin.deleteUser(createdAuth.user.id).catch(() => {});
      await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
      res.status(500).json({ error: 'Unable to finish creating student profile.' });
      return;
    }

    await supabaseAdmin
      .from('students')
      .update({
        user_id: createdAuth.user.id,
        activation_status: 'ACTIVATED',
        updated_at: new Date().toISOString(),
      })
      .eq('id', student.id);

    await supabaseAdmin.from('audit_logs').insert({
      actor_id: createdAuth.user.id,
      action: 'STUDENT_ACTIVATED',
      target_type: 'student',
      target_id: student.id,
      details: { matric_number: student.matric_number },
      ip_address: req.ip || null,
    });

    res.status(201).json({
      message:
        'Your student account is activated. You can now sign in with your matriculation number and password.',
    });
  } catch {
    await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
    res.status(500).json({ error: 'Unexpected error completing activation.' });
  }
});

// Activated Student Login with 12-digit Matriculation Number + Password
router.post('/student/login', authRateLimiter, async (req: Request, res: Response) => {
  const supabaseAdmin = getSupabaseAdmin();
  const supabasePublic = getSupabasePublic();
  if (!supabaseAdmin || !supabasePublic) {
    console.error('[auth/student/login] Supabase environment variables are missing or invalid.');
    res.status(500).json({
      error: 'Student sign-in is temporarily unavailable. Please contact your class administrator.',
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
    res.status(400).json({ error: 'Matriculation number and password are required.' });
    return;
  }

  if (!isValidStudentMatricNumber(matricNumber)) {
    res.status(401).json({ error: 'Invalid matriculation number or password.' });
    return;
  }

  try {
    const internalEmail = buildInternalStudentEmail(matricNumber);
    const { data, error } = await supabasePublic.auth.signInWithPassword({
      email: internalEmail,
      password,
    });

    if (error || !data.user || !data.session) {
      res.status(401).json({ error: 'Invalid matriculation number or password.' });
      return;
    }

    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('id, role, first_name, surname, matric_number, is_active')
      .eq('id', data.user.id)
      .maybeSingle();

    const { data: student } = await supabaseAdmin
      .from('students')
      .select(
        'id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
      )
      .eq('user_id', data.user.id)
      .maybeSingle();

    if (
      !profile ||
      profile.role !== 'student' ||
      !profile.is_active ||
      !student ||
      student.activation_status !== 'ACTIVATED'
    ) {
      await supabaseAdmin.auth.admin.signOut(data.session.access_token).catch(() => {});
      res.status(401).json({
        error: 'This student account is suspended or not active. Contact your class administrator.',
      });
      return;
    }

    res.json({
      accessToken: data.session.access_token,
      user: {
        id: profile.id,
        email: internalEmail,
        role: 'student',
        firstName: profile.first_name,
        surname: profile.surname,
        matricNumber: profile.matric_number,
      },
      student,
    });
  } catch {
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
});

// Admin-assisted single-use password recovery
router.post('/student/recover', authRateLimiter, async (req: Request, res: Response) => {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    console.error('[auth/student/recover] Supabase environment variables are missing or invalid.');
    res.status(500).json({
      error: 'Password recovery is temporarily unavailable. Please contact your class administrator.',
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
    res.status(400).json({ error: 'All recovery fields are required.' });
    return;
  }

  if (newPassword.length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters long.' });
    return;
  }

  const verification = await verifyActivationEligibility(
    matricNumber,
    surname,
    recoveryCode,
    'RECOVERY',
  );
  if (!verification.ok) {
    res.status(verification.status).json({ error: verification.error });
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

  if (claimErr || !claimedCode || !student.user_id) {
    res.status(400).json({ error: GENERIC_ACTIVATION_ERROR });
    return;
  }

  const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(student.user_id, {
    password: newPassword,
  });

  if (updateErr) {
    await supabaseAdmin.from('activation_codes').update({ used_at: null }).eq('id', codeRecord.id);
    res.status(500).json({ error: 'Unable to reset password right now.' });
    return;
  }

  await supabaseAdmin.from('audit_logs').insert({
    actor_id: student.user_id,
    action: 'STUDENT_PASSWORD_RECOVERED',
    target_type: 'student',
    target_id: student.id,
    details: { matric_number: student.matric_number },
    ip_address: req.ip || null,
  });

  res.json({
    message: 'Password updated successfully. You can now sign in with your new password.',
  });
});

router.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }

  let studentRecord = null;
  if (req.authUser.role === 'student') {
    const { data } = await supabase
      .from('students')
      .select(
        'id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status',
      )
      .eq('user_id', req.authUser.id)
      .maybeSingle();
    studentRecord = data || null;
  }

  res.json({
    user: req.authUser,
    student: studentRecord,
  });
});

router.post('/logout', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

export default router;
