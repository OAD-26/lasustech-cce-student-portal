import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router, type Response } from 'express';
import { getEnvConfig, getEnvStatus } from '../config/env.ts';
import { checkSupabasePublicKeyHealth, getSupabaseAdmin } from '../config/supabase.ts';
import { requireAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import { authRateLimiter } from '../middleware/rateLimit.ts';
import {
  buildInternalAdminEmail,
  hashAdminActivationCode,
  isValidCceMatricNumber,
  normalizeMatricNumber,
} from '../utils/activationCode.ts';
import {
  getRequestId,
  logError,
  logInfo,
  logWarn,
  writeDetailedAuditLog,
} from '../utils/logger.ts';

const router = Router();

// Enforce authenticated database-assigned administrator access on ALL setup endpoints
// First-admin bootstrap must be reachable before any admin exists; the handler itself
// enforces the zero-admin check and the optional ADMIN_BOOTSTRAP_KEY.
router.use((req, res, next) => {
  if (req.method === 'POST' && req.path === '/bootstrap-admin') {
    next();
    return;
  }
  return requireAdmin(req as AuthenticatedRequest, res, next);
});

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isMissingRelationOrColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = error.code || '';
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find')
  );
}

router.get('/status', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const envStatus = getEnvStatus();

  if (!envStatus.isConfigured) {
    logWarn('setup-status', 'ENV_VARS_MISSING', {
      requestId,
      actorId: req.authUser?.id || null,
      missingVars: envStatus.missingVars,
      runtimeSource: envStatus.runtimeSource,
    });
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: `Missing environment variables in ${envStatus.runtimeSource}: ${envStatus.missingVars.join(', ')}.`,
      requestId,
    });
    return;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    logError('setup-status', 'SUPABASE_CLIENT_NULL', new Error('getSupabaseAdmin returned null'), {
      requestId,
      actorId: req.authUser?.id || null,
    });
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: 'Unable to initialize Supabase client.',
      requestId,
    });
    return;
  }

  try {
    const { error: settingsError } = await supabase
      .from('portal_settings')
      .select('id')
      .limit(1);

    if (settingsError) {
      if (isMissingRelationOrColumn(settingsError)) {
        logWarn('setup-status', 'SCHEMA_NOT_CREATED', {
          requestId,
          actorId: req.authUser?.id || null,
          pgCode: settingsError.code,
          pgMessage: settingsError.message,
        });
        res.json({
          connected: true,
          schemaReady: false,
          needsUpgradeMigration: false,
          hasAdmin: false,
          env: envStatus,
          message:
            'Connected to Supabase, but database tables have not been created yet. Run the SQL migration.',
          requestId,
        });
        return;
      }

      logError('setup-status', 'SUPABASE_QUERY_FAILED', settingsError, {
        requestId,
        actorId: req.authUser?.id || null,
      });
      res.json({
        connected: false,
        schemaReady: false,
        needsUpgradeMigration: false,
        hasAdmin: false,
        env: envStatus,
        message: `Could not reach Supabase database (${settingsError.code || 'ERROR'}: ${settingsError.message}).`,
        requestId,
      });
      return;
    }

    const { error: profileColumnsError } = await supabase
      .from('profiles')
      .select('id, username, admin_code_hash, failed_login_attempts, locked_until')
      .limit(1);

    const { error: studentColumnsError } = await supabase
      .from('students')
      .select('id, other_names')
      .limit(1);

    if (profileColumnsError || studentColumnsError) {
      const missingCol =
        isMissingRelationOrColumn(profileColumnsError) ||
        isMissingRelationOrColumn(studentColumnsError);

      logWarn('setup-status', 'SCHEMA_UPGRADE_REQUIRED', {
        requestId,
        actorId: req.authUser?.id || null,
        profileColumnsError: profileColumnsError?.message || null,
        studentColumnsError: studentColumnsError?.message || null,
        missingCol,
      });

      res.json({
        connected: true,
        schemaReady: false,
        needsUpgradeMigration: missingCol,
        hasAdmin: false,
        env: envStatus,
        message: missingCol
          ? 'Database tables exist, but migration 003_matric_and_admin_auth.sql is still required.'
          : 'Database connection succeeded, but profiles/students tables are not ready yet.',
        requestId,
      });
      return;
    }

    const { count: adminCount, error: adminError } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');

    if (adminError) {
      logError('setup-status', 'ADMIN_COUNT_FAILED', adminError, {
        requestId,
        actorId: req.authUser?.id || null,
      });
      res.json({
        connected: true,
        schemaReady: false,
        needsUpgradeMigration: false,
        hasAdmin: false,
        env: envStatus,
        message: `Database connection succeeded, but administrator check failed (${adminError.message}).`,
        requestId,
      });
      return;
    }

    const { error: mediaColumnsError } = await supabase
      .from('announcements')
      .select('id, media_type, media_bucket, media_path')
      .limit(1);

    const { error: timetableColumnsError } = await supabase
      .from('timetables')
      .select('id, title, is_public, attachment_path')
      .limit(1);

    const needsMediaUpgradeMigration =
      isMissingRelationOrColumn(mediaColumnsError) ||
      isMissingRelationOrColumn(timetableColumnsError);

    const publicKeyHealth = await checkSupabasePublicKeyHealth(true);

    logInfo('setup-status', 'CHECK_OK', {
      requestId,
      actorId: req.authUser?.id || null,
      adminCount: adminCount || 0,
      needsMediaUpgradeMigration,
      publicAuthKeyHealthy: publicKeyHealth.healthy,
      runtimeSource: envStatus.runtimeSource,
    });

    res.json({
      connected: true,
      schemaReady: true,
      needsUpgradeMigration: false,
      needsMediaUpgradeMigration,
      hasAdmin: (adminCount || 0) > 0,
      publicAuthKeyHealthy: publicKeyHealth.healthy,
      publicAuthKeyError: publicKeyHealth.error,
      env: envStatus,
      message: !publicKeyHealth.healthy
        ? publicKeyHealth.error || 'Supabase public key (SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY) is invalid.'
        : needsMediaUpgradeMigration
          ? 'Core tables are ready. Optional migration 004_announcements_media_and_timetables.sql is available to enable native media & timetable columns.'
          : 'Supabase PostgreSQL and Auth are connected and ready.',
      requestId,
    });
  } catch (err) {
    logError('setup-status', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      actorId: req.authUser?.id || null,
    });
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: 'Unexpected error checking Supabase connection.',
      requestId,
    });
  }
});

router.get('/migration-sql', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const fileParam = String(req.query.file || '001');
  const requested =
    fileParam === '006'
      ? '006_courses_and_media_center.sql'
      : fileParam === '005'
        ? '005_payment_receipts_optional.sql'
        : fileParam === '004'
          ? '004_announcements_media_and_timetables.sql'
          : fileParam === '003'
            ? '003_matric_and_admin_auth.sql'
            : fileParam === '002'
              ? '002_activation_code_enhancements.sql'
              : '001_initial_schema.sql';
  const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const sqlPath = path.resolve(migrationsDir, requested);

  try {
    if (!sqlPath.startsWith(migrationsDir + path.sep)) {
      logWarn('setup-migration-sql', 'INVALID_PATH_ATTEMPT', {
        requestId,
        actorId: req.authUser?.id || null,
        requestedFile: req.query.file || null,
      });
      res.status(400).json({ error: 'Invalid migration file path.', requestId });
      return;
    }

    const sql = await fs.readFile(sqlPath, 'utf8');
    logInfo('setup-migration-sql', 'MIGRATION_SQL_READ', {
      requestId,
      actorId: req.authUser?.id || null,
      filename: requested,
      bytes: sql.length,
    });
    res.json({ filename: requested, sql, requestId });
  } catch (err) {
    logError('setup-migration-sql', 'MIGRATION_FILE_READ_FAILED', err, {
      requestId,
      actorId: req.authUser?.id || null,
      filename: requested,
      resolvedPath: sqlPath,
    });
    res.status(500).json({ error: 'Unable to load database migration script.', requestId });
  }
});

router.post('/bootstrap-admin', authRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);

  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      logError('setup-bootstrap', 'SUPABASE_UNCONFIGURED', new Error('Supabase client unavailable'), {
        requestId,
        actorId: req.authUser?.id || null,
      });
      res.status(500).json({
        error: 'Connect Supabase credentials before creating an administrator.',
        requestId,
      });
      return;
    }

    const {
      username,
      matricNumber,
      firstName,
      surname,
      adminActivationCode,
      recoveryEmail,
      bootstrapKey,
    } = req.body || {};

    if (
      typeof username !== 'string' ||
      typeof matricNumber !== 'string' ||
      typeof firstName !== 'string' ||
      typeof surname !== 'string' ||
      typeof adminActivationCode !== 'string'
    ) {
      logWarn('setup-bootstrap', 'VALIDATION_MISSING_FIELDS', {
        requestId,
        actorId: req.authUser?.id || null,
      });
      res.status(400).json({ error: 'All required administrator fields must be provided.', requestId });
      return;
    }

    const cleanUsername = username.trim();
    const cleanMatric = normalizeMatricNumber(matricNumber);
    const cleanFirstName = firstName.trim();
    const cleanSurname = surname.trim();
    const cleanCode = adminActivationCode.trim();

    if (!/^[A-Za-z0-9_-]{3,32}$/.test(cleanUsername)) {
      logWarn('setup-bootstrap', 'VALIDATION_INVALID_USERNAME', {
        requestId,
        actorId: req.authUser?.id || null,
        username: cleanUsername,
      });
      res.status(400).json({
        error: 'Username must be 3–32 characters using letters, numbers, underscores, or hyphens.',
        requestId,
      });
      return;
    }

    if (!isValidCceMatricNumber(cleanMatric)) {
      logWarn('setup-bootstrap', 'VALIDATION_INVALID_MATRIC', {
        requestId,
        actorId: req.authUser?.id || null,
        matricNumber: cleanMatric,
      });
      res.status(400).json({
        error: 'Matriculation number must be a 12-digit CCE number starting with 260403010.',
        requestId,
      });
      return;
    }

    if (!cleanFirstName || !cleanSurname) {
      logWarn('setup-bootstrap', 'VALIDATION_EMPTY_NAME', { requestId });
      res.status(400).json({ error: 'First name and surname cannot be empty.', requestId });
      return;
    }

    if (cleanCode.length < 12) {
      logWarn('setup-bootstrap', 'VALIDATION_WEAK_ADMIN_CODE', {
        requestId,
        codeLength: cleanCode.length,
      });
      res.status(400).json({
        error: 'Administrator activation code must be at least 12 characters long.',
        requestId,
      });
      return;
    }

    const cfg = getEnvConfig();
    if (cfg.adminBootstrapKey) {
      if (typeof bootstrapKey !== 'string' || !bootstrapKey.trim()) {
        logWarn('setup-bootstrap', 'BOOTSTRAP_KEY_MISSING', {
          requestId,
          actorId: req.authUser?.id || null,
        });
        res.status(401).json({
          error: 'Enter your ADMIN_BOOTSTRAP_KEY to create the first administrator.',
          requestId,
        });
        return;
      }
      if (!safeCompare(bootstrapKey.trim(), cfg.adminBootstrapKey)) {
        logWarn('setup-bootstrap', 'BOOTSTRAP_KEY_MISMATCH', {
          requestId,
          actorId: req.authUser?.id || null,
          targetUsername: cleanUsername,
          targetMatric: cleanMatric,
        });
        await writeDetailedAuditLog(supabase, {
          req,
          actorId: req.authUser?.id || null,
          action: 'ADMIN_BOOTSTRAP_DENIED',
          targetType: 'profile',
          outcome: 'DENIED',
          summary: `Admin bootstrap rejected due to invalid ADMIN_BOOTSTRAP_KEY for ${cleanUsername} (${cleanMatric}).`,
          details: { reason: 'BOOTSTRAP_KEY_MISMATCH', targetUsername: cleanUsername, targetMatric: cleanMatric },
        });
        res.status(401).json({
          error: 'Invalid administrator setup key (ADMIN_BOOTSTRAP_KEY).',
          requestId,
        });
        return;
      }
      if (safeCompare(cleanCode, cfg.adminBootstrapKey)) {
        logWarn('setup-bootstrap', 'ADMIN_CODE_SAME_AS_BOOTSTRAP_KEY', { requestId });
        res.status(400).json({
          error: 'Administrator activation code must be different from ADMIN_BOOTSTRAP_KEY.',
          requestId,
        });
        return;
      }
    }

    let cleanEmail: string | null = null;
    if (typeof recoveryEmail === 'string' && recoveryEmail.trim()) {
      const trimmed = recoveryEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        res.status(400).json({ error: 'Please enter a valid optional recovery email.', requestId });
        return;
      }
      cleanEmail = trimmed;
    }

    const { error: schemaCheckErr } = await supabase
      .from('profiles')
      .select('id, username, admin_code_hash, failed_login_attempts, locked_until')
      .limit(1);

    if (schemaCheckErr) {
      logError('setup-bootstrap', 'SCHEMA_CHECK_FAILED', schemaCheckErr, { requestId });
      res.status(400).json({
        error: isMissingRelationOrColumn(schemaCheckErr)
          ? 'Database schema needs updating. Run supabase/migrations/003_matric_and_admin_auth.sql in Supabase SQL Editor first.'
          : `Database check failed: ${schemaCheckErr.message}`,
        requestId,
      });
      return;
    }

    const { count: existingAdmins, error: countError } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');

    if (countError) {
      logError('setup-bootstrap', 'ADMIN_COUNT_FAILED', countError, { requestId });
      res.status(400).json({
        error: `Unable to check existing administrators: ${countError.message}`,
        requestId,
      });
      return;
    }

    if ((existingAdmins || 0) > 0) {
      logWarn('setup-bootstrap', 'ALREADY_EXISTS_CONFLICT', {
        requestId,
        actorId: req.authUser?.id || null,
        existingAdmins,
        attemptedUsername: cleanUsername,
      });
      res.status(409).json({
        error: 'An administrator account already exists. Sign in via the Administrator Login page.',
        requestId,
      });
      return;
    }

    const internalAdminEmail = buildInternalAdminEmail(cleanUsername);
    const randomAuthPassword = crypto.randomBytes(32).toString('hex');
    const codeHash = hashAdminActivationCode(cleanCode);

    let createdUserId: string | null = null;
    const { data: createdAuth, error: createError } = await supabase.auth.admin.createUser({
      email: internalAdminEmail,
      password: randomAuthPassword,
      email_confirm: true,
      user_metadata: {
        role: 'admin',
        username: cleanUsername,
        matric_number: cleanMatric,
        first_name: cleanFirstName,
        surname: cleanSurname,
      },
    });

    if (createError) {
      const msg = (createError.message || '').toLowerCase();
      if (msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
        logWarn('setup-bootstrap', 'ORPHAN_AUTH_CLEANUP_ATTEMPT', {
          requestId,
          internalAdminEmail,
        });
        const { data: userList } = await supabase.auth.admin.listUsers({ page: 1, perPage: 200 });
        const orphan = (userList?.users as Array<{ id: string; email?: string }> | undefined)?.find(
          (u) => (u.email || '').toLowerCase() === internalAdminEmail.toLowerCase(),
        );
        if (orphan) {
          const { data: existingProfile } = await supabase
            .from('profiles')
            .select('id, role')
            .eq('id', orphan.id)
            .maybeSingle();

          if (!existingProfile) {
            await supabase.auth.admin.deleteUser(orphan.id);
            const retryRes = await supabase.auth.admin.createUser({
              email: internalAdminEmail,
              password: randomAuthPassword,
              email_confirm: true,
              user_metadata: {
                role: 'admin',
                username: cleanUsername,
                matric_number: cleanMatric,
                first_name: cleanFirstName,
                surname: cleanSurname,
              },
            });
            if (retryRes.error || !retryRes.data.user) {
              logError('setup-bootstrap', 'AUTH_RETRY_FAILED', retryRes.error, {
                requestId,
                internalAdminEmail,
              });
              res.status(400).json({
                error: retryRes.error?.message || 'Could not create administrator auth user.',
                requestId,
              });
              return;
            }
            createdUserId = retryRes.data.user.id;
          }
        }
      }

      if (!createdUserId) {
        logError('setup-bootstrap', 'AUTH_CREATE_USER_FAILED', createError, {
          requestId,
          internalAdminEmail,
        });
        res.status(400).json({
          error: createError.message || 'Could not create administrator auth user.',
          requestId,
        });
        return;
      }
    } else if (createdAuth.user) {
      createdUserId = createdAuth.user.id;
    }

    if (!createdUserId) {
      logError('setup-bootstrap', 'NO_CREATED_USER_ID', new Error('User ID missing after Auth creation'), {
        requestId,
      });
      res.status(500).json({ error: 'Administrator auth user was not returned by Supabase.', requestId });
      return;
    }

    const { error: profileError } = await supabase.from('profiles').insert({
      id: createdUserId,
      role: 'admin',
      username: cleanUsername,
      first_name: cleanFirstName,
      surname: cleanSurname,
      matric_number: cleanMatric,
      recovery_email: cleanEmail,
      admin_code_hash: codeHash,
      is_active: true,
    });

    if (profileError) {
      logError('setup-bootstrap', 'PROFILE_INSERT_FAILED', profileError, {
        requestId,
        createdUserId,
        username: cleanUsername,
        matricNumber: cleanMatric,
      });
      await supabase.auth.admin.deleteUser(createdUserId).catch((delErr) => {
        logError('setup-bootstrap', 'ROLLBACK_DELETE_USER_FAILED', delErr, { requestId, createdUserId });
      });
      res.status(500).json({
        error: `Failed to create administrator profile record: ${profileError.message}`,
        requestId,
      });
      return;
    }

    const { data: confirmedProfile } = await supabase
      .from('profiles')
      .select('id, role, username, matric_number')
      .eq('id', createdUserId)
      .eq('role', 'admin')
      .maybeSingle();

    if (!confirmedProfile) {
      logError('setup-bootstrap', 'PROFILE_CONFIRM_MISSING', new Error('Inserted admin profile not found'), {
        requestId,
        createdUserId,
      });
      await supabase.auth.admin.deleteUser(createdUserId).catch(() => {});
      res.status(500).json({ error: 'Administrator profile could not be verified after saving.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: createdUserId,
      action: 'ADMIN_BOOTSTRAPPED',
      targetType: 'profile',
      targetId: createdUserId,
      outcome: 'SUCCESS',
      summary: `Administrator ${cleanUsername} (${cleanFirstName} ${cleanSurname}, ${cleanMatric}) provisioned.`,
      details: {
        username: cleanUsername,
        matric_number: cleanMatric,
        first_name: cleanFirstName,
        surname: cleanSurname,
        hasRecoveryEmail: Boolean(cleanEmail),
      },
    });

    logInfo('setup-bootstrap', 'ADMIN_BOOTSTRAPPED', {
      requestId,
      createdUserId,
      username: cleanUsername,
      matricNumber: cleanMatric,
    });

    res.status(201).json({
      message: 'First administrator account created successfully. You can now sign in via Administrator Login.',
      requestId,
    });
  } catch (err) {
    logError('setup-bootstrap', 'UNHANDLED_EXCEPTION', err, { requestId });
    res.status(500).json({
      error: err instanceof Error ? `Server error: ${err.message}` : 'Unexpected error creating administrator account.',
      requestId,
    });
  }
});

export default router;
