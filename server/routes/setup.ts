import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getEnvConfig, getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin } from '../config/supabase.ts';
import { requireAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import { authRateLimiter } from '../middleware/rateLimit.ts';
import {
  buildInternalAdminEmail,
  hashAdminActivationCode,
  isValidCceMatricNumber,
  normalizeMatricNumber,
} from '../utils/activationCode.ts';

const router = Router();

// Enforce authenticated database-assigned administrator access on ALL setup endpoints
router.use(requireAdmin);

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

router.get('/status', async (_req: Request, res: Response) => {
  const envStatus = getEnvStatus();

  if (!envStatus.isConfigured) {
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: 'Supabase environment variables are not configured yet.',
    });
    return;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: 'Unable to initialize Supabase client.',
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
        res.json({
          connected: true,
          schemaReady: false,
          needsUpgradeMigration: false,
          hasAdmin: false,
          env: envStatus,
          message:
            'Connected to Supabase, but database tables have not been created yet. Run the SQL migration.',
        });
        return;
      }

      res.json({
        connected: false,
        schemaReady: false,
        needsUpgradeMigration: false,
        hasAdmin: false,
        env: envStatus,
        message: 'Could not reach Supabase database. Verify your SUPABASE_URL and keys.',
      });
      return;
    }

    // Verify both base profiles table and 003 upgrade columns exist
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

      res.json({
        connected: true,
        schemaReady: false,
        needsUpgradeMigration: missingCol,
        hasAdmin: false,
        env: envStatus,
        message: missingCol
          ? 'Database tables exist, but migration 003_matric_and_admin_auth.sql is still required.'
          : 'Database connection succeeded, but profiles/students tables are not ready yet.',
      });
      return;
    }

    const { count: adminCount, error: adminError } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');

    if (adminError) {
      res.json({
        connected: true,
        schemaReady: false,
        needsUpgradeMigration: false,
        hasAdmin: false,
        env: envStatus,
        message: 'Database connection succeeded, but administrator check failed.',
      });
      return;
    }

    res.json({
      connected: true,
      schemaReady: true,
      needsUpgradeMigration: false,
      hasAdmin: (adminCount || 0) > 0,
      env: envStatus,
      message: 'Supabase PostgreSQL and Auth are connected and ready.',
    });
  } catch (err) {
    console.error('[setup/status] unexpected error:', err instanceof Error ? err.message : err);
    res.json({
      connected: false,
      schemaReady: false,
      needsUpgradeMigration: false,
      hasAdmin: false,
      env: envStatus,
      message: 'Unexpected error checking Supabase connection.',
    });
  }
});

router.get('/migration-sql', async (req: Request, res: Response) => {
  try {
    const requested = req.query.file === '003' ? '003_matric_and_admin_auth.sql' : '001_initial_schema.sql';
    const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
    const sqlPath = path.resolve(migrationsDir, requested);
    if (!sqlPath.startsWith(migrationsDir + path.sep)) {
      res.status(400).json({ error: 'Invalid migration file path.' });
      return;
    }
    const sql = await fs.readFile(sqlPath, 'utf8');
    res.json({ filename: requested, sql });
  } catch {
    res.status(500).json({ error: 'Unable to load database migration script.' });
  }
});

router.post('/bootstrap-admin', authRateLimiter, async (req: Request, res: Response) => {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      res.status(500).json({ error: 'Connect Supabase credentials before creating an administrator.' });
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
      res.status(400).json({ error: 'All required administrator fields must be provided.' });
      return;
    }

    const cleanUsername = username.trim();
    const cleanMatric = normalizeMatricNumber(matricNumber);
    const cleanFirstName = firstName.trim();
    const cleanSurname = surname.trim();
    const cleanCode = adminActivationCode.trim();

    if (!/^[A-Za-z0-9_-]{3,32}$/.test(cleanUsername)) {
      res.status(400).json({
        error: 'Username must be 3–32 characters using letters, numbers, underscores, or hyphens.',
      });
      return;
    }

    if (!isValidCceMatricNumber(cleanMatric)) {
      res.status(400).json({
        error: 'Matriculation number must be a 12-digit CCE number starting with 260403010.',
      });
      return;
    }

    if (!cleanFirstName || !cleanSurname) {
      res.status(400).json({ error: 'First name and surname cannot be empty.' });
      return;
    }

    if (cleanCode.length < 12) {
      res.status(400).json({
        error: 'Administrator activation code must be at least 12 characters long.',
      });
      return;
    }

    const cfg = getEnvConfig();
    if (cfg.adminBootstrapKey) {
      if (typeof bootstrapKey !== 'string' || !bootstrapKey.trim()) {
        res.status(401).json({ error: 'Enter your ADMIN_BOOTSTRAP_KEY to create the first administrator.' });
        return;
      }
      if (!safeCompare(bootstrapKey.trim(), cfg.adminBootstrapKey)) {
        // Use 401 instead of 403 so nginx proxy does not replace JSON with forbidden.html
        res.status(401).json({ error: 'Invalid administrator setup key (ADMIN_BOOTSTRAP_KEY).' });
        return;
      }
      if (safeCompare(cleanCode, cfg.adminBootstrapKey)) {
        res.status(400).json({
          error: 'Administrator activation code must be different from ADMIN_BOOTSTRAP_KEY.',
        });
        return;
      }
    }

    let cleanEmail: string | null = null;
    if (typeof recoveryEmail === 'string' && recoveryEmail.trim()) {
      const trimmed = recoveryEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        res.status(400).json({ error: 'Please enter a valid optional recovery email.' });
        return;
      }
      cleanEmail = trimmed;
    }

    // Verify required schema columns exist before creating Auth user
    const { error: schemaCheckErr } = await supabase
      .from('profiles')
      .select('id, username, admin_code_hash, failed_login_attempts, locked_until')
      .limit(1);

    if (schemaCheckErr) {
      console.error('[setup/bootstrap-admin] schema check error:', schemaCheckErr.code, schemaCheckErr.message);
      res.status(400).json({
        error: isMissingRelationOrColumn(schemaCheckErr)
          ? 'Database schema needs updating. Run supabase/migrations/003_matric_and_admin_auth.sql in Supabase SQL Editor first.'
          : `Database check failed: ${schemaCheckErr.message}`,
      });
      return;
    }

    // Ensure zero admins exist before allowing bootstrap (safe retry / idempotency guard)
    const { count: existingAdmins, error: countError } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');

    if (countError) {
      console.error('[setup/bootstrap-admin] count error:', countError.code, countError.message);
      res.status(400).json({ error: `Unable to check existing administrators: ${countError.message}` });
      return;
    }

    if ((existingAdmins || 0) > 0) {
      res.status(409).json({
        error: 'An administrator account already exists. Sign in via the Administrator Login page.',
      });
      return;
    }

    const internalAdminEmail = buildInternalAdminEmail(cleanUsername);
    const randomAuthPassword = crypto.randomBytes(32).toString('hex');
    const codeHash = hashAdminActivationCode(cleanCode);

    // Create user in Supabase Auth; if an orphaned auth user remained from an interrupted attempt
    // while zero admin profiles exist, clean it up safely before retrying.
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
        const { data: userList } = await supabase.auth.admin.listUsers({ page: 1, perPage: 200 });
        const orphan = userList?.users?.find(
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
              console.error('[setup/bootstrap-admin] auth retry error:', retryRes.error?.message);
              res.status(400).json({
                error: retryRes.error?.message || 'Could not create administrator auth user.',
              });
              return;
            }
            createdUserId = retryRes.data.user.id;
          }
        }
      }

      if (!createdUserId) {
        console.error('[setup/bootstrap-admin] auth createUser error:', createError.message);
        res.status(400).json({
          error: createError.message || 'Could not create administrator auth user.',
        });
        return;
      }
    } else if (createdAuth.user) {
      createdUserId = createdAuth.user.id;
    }

    if (!createdUserId) {
      res.status(500).json({ error: 'Administrator auth user was not returned by Supabase.' });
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
      console.error('[setup/bootstrap-admin] profile insert error:', profileError.code, profileError.message);
      await supabase.auth.admin.deleteUser(createdUserId).catch(() => {});
      res.status(500).json({
        error: `Failed to create administrator profile record: ${profileError.message}`,
      });
      return;
    }

    // Confirm persisted admin profile in DB
    const { data: confirmedProfile } = await supabase
      .from('profiles')
      .select('id, role, username, matric_number')
      .eq('id', createdUserId)
      .eq('role', 'admin')
      .maybeSingle();

    if (!confirmedProfile) {
      await supabase.auth.admin.deleteUser(createdUserId).catch(() => {});
      res.status(500).json({ error: 'Administrator profile could not be verified after saving.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: createdUserId,
      action: 'ADMIN_BOOTSTRAPPED',
      target_type: 'profile',
      target_id: createdUserId,
      details: { username: cleanUsername, matric_number: cleanMatric },
      ip_address: req.ip || null,
    });

    res.status(201).json({
      message: 'First administrator account created successfully. You can now sign in via Administrator Login.',
    });
  } catch (err) {
    console.error('[setup/bootstrap-admin] unhandled error:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: err instanceof Error ? `Server error: ${err.message}` : 'Unexpected error creating administrator account.',
    });
  }
});

export default router;
