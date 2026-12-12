import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { getEnvConfig } from '../config/env.ts';
import { checkSupabasePublicKeyHealth, getSupabaseAdmin } from '../config/supabase.ts';
import { requireAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  ADMIN_MATRIC_NUMBER,
  canonicalizeDepartment,
  computeExpiryIso,
  generateReadableActivationCode,
  hashActivationCode,
  isCivilEngineeringDepartment,
  isValidStudentMatricNumber,
  normalizeMatricNumber,
  normalizePersonName,
  parseStudentLevel,
} from '../utils/activationCode.ts';
import {
  getRequestId,
  logError,
  logInfo,
  logWarn,
  writeDetailedAuditLog,
} from '../utils/logger.ts';
import { checkMediaSchemaUpgraded } from '../utils/contentStore.ts';
import {
  createSignedReadUrl,
  isSchemaUpgradeMissingError,
  isValidStoragePath,
  sanitizeUploadFileName,
} from '../utils/storageMedia.ts';
import adminContentRoutes from './adminContent.ts';

const router = Router();

router.use(requireAdmin);
router.use(adminContentRoutes);

async function insertUniqueActivationCode(
  studentId: string,
  codeType: 'ACTIVATION' | 'RECOVERY',
  adminUserId: string,
  requestId: string,
) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error('Database not connected');
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const plaintextCode = generateReadableActivationCode();
    const codeHash = hashActivationCode(plaintextCode);
    const expiresAt = computeExpiryIso(30);

    const { data, error } = await supabase
      .from('activation_codes')
      .insert({
        student_id: studentId,
        code_hash: codeHash,
        code_type: codeType,
        expires_at: expiresAt,
        created_by: adminUserId,
      })
      .select('id, student_id, code_type, expires_at, created_at')
      .single();

    if (!error && data) {
      return { plaintextCode, codeRecord: data };
    }

    const msg = (error?.message || '').toLowerCase();
    if (error?.code === '23505' && msg.includes('hash')) {
      logWarn('admin-activation-code', 'HASH_COLLISION_RETRY', {
        requestId,
        studentId,
        codeType,
        attempt: attempt + 1,
      });
      continue;
    }

    logError('admin-activation-code', 'INSERT_FAILED', error, {
      requestId,
      studentId,
      codeType,
      attempt: attempt + 1,
    });
    throw new Error(error?.message || 'Unable to generate activation code.');
  }

  throw new Error('Could not generate a unique activation code. Please try again.');
}

router.get('/overview', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    logError('admin-overview', 'SUPABASE_UNCONFIGURED', new Error('Database is not connected'), {
      requestId,
    });
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const [
      totalStudentsRes,
      activatedStudentsRes,
      paidStudentsRes,
      unpaidStudentsRes,
      materialsRes,
      announcementsRes,
      settingsRes,
      auditLogsRes,
      allStudentsRes,
      activeCodesRes,
      verifyFailuresRes,
    ] = await Promise.all([
      supabase.from('students').select('id', { count: 'exact', head: true }),
      supabase.from('students').select('id', { count: 'exact', head: true }).eq('activation_status', 'ACTIVATED'),
      supabase.from('students').select('id', { count: 'exact', head: true }).eq('payment_status', 'PAID'),
      supabase.from('students').select('id', { count: 'exact', head: true }).eq('payment_status', 'UNPAID'),
      supabase.from('course_materials').select('id', { count: 'exact', head: true }),
      supabase.from('announcements').select('id', { count: 'exact', head: true }),
      supabase.from('portal_settings').select('*').eq('id', 1).maybeSingle(),
      supabase
        .from('audit_logs')
        .select('id, actor_id, action, target_type, target_id, details, ip_address, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('students')
        .select('id, department, level, payment_status, activation_status'),
      supabase
        .from('activation_codes')
        .select('student_id, expires_at')
        .eq('code_type', 'ACTIVATION')
        .is('used_at', null)
        .is('revoked_at', null),
      supabase
        .from('audit_logs')
        .select('id, action, target_id, details, created_at')
        .in('action', [
          'STUDENT_VERIFY_IDENTITY_FAILED',
          'ACTIVATION_CODE_VERIFICATION_FAILED',
          'ACTIVATION_CODE_AUTO_REVOKED',
          'STUDENT_LOGIN_FAILED',
          'PASSWORD_RECOVERY_FAILED',
        ])
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    const queryErrors = [
      totalStudentsRes.error,
      activatedStudentsRes.error,
      paidStudentsRes.error,
      unpaidStudentsRes.error,
      materialsRes.error,
      announcementsRes.error,
      settingsRes.error,
      auditLogsRes.error,
      allStudentsRes.error,
      activeCodesRes.error,
      verifyFailuresRes.error,
    ].filter(Boolean);

    if (queryErrors.length > 0) {
      logWarn('admin-overview', 'PARTIAL_QUERY_ERRORS', {
        requestId,
        adminId: req.authUser?.id || null,
        errors: queryErrors,
      });
    }

    const nowMs = Date.now();
    const activeCodeStudents = new Set<string>();
    for (const c of activeCodesRes.data || []) {
      if (new Date(c.expires_at).getTime() > nowMs) {
        activeCodeStudents.add(c.student_id);
      }
    }

    const readiness = {
      readyToVerify: 0,
      paidNeedsCode: 0,
      unpaidOrPending: 0,
      ineligibleDeptOrLevel: 0,
      alreadyActivated: 0,
      suspended: 0,
    };

    for (const s of allStudentsRes.data || []) {
      if (s.activation_status === 'ACTIVATED') {
        readiness.alreadyActivated += 1;
      } else if (s.activation_status === 'SUSPENDED') {
        readiness.suspended += 1;
      } else if (!isCivilEngineeringDepartment(s.department || '') || s.level !== 100) {
        readiness.ineligibleDeptOrLevel += 1;
      } else if (s.payment_status !== 'PAID') {
        readiness.unpaidOrPending += 1;
      } else if (activeCodeStudents.has(s.id)) {
        readiness.readyToVerify += 1;
      } else {
        readiness.paidNeedsCode += 1;
      }
    }

    const [mediaSchemaUpgraded, publicKeyHealth] = await Promise.all([
      checkMediaSchemaUpgraded(supabase),
      checkSupabasePublicKeyHealth(false),
    ]);

    res.json({
      stats: {
        totalStudents: totalStudentsRes.count || 0,
        activatedAccounts: activatedStudentsRes.count || 0,
        paidStudents: paidStudentsRes.count || 0,
        unpaidStudents: unpaidStudentsRes.count || 0,
        uploadedMaterials: materialsRes.count || 0,
        totalAnnouncements: announcementsRes.count || 0,
      },
      readiness,
      recentVerificationFailures: verifyFailuresRes.data || [],
      settings: settingsRes.data || null,
      auditLogs: auditLogsRes.data || [],
      codePepperConfigured: getEnvConfig().codePepperConfigured,
      publicAuthKeyHealthy: publicKeyHealth.healthy,
      publicAuthKeyError: publicKeyHealth.error,
      mediaSchemaUpgraded,
    });
  } catch (err) {
    logError('admin-overview', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser?.id || null,
    });
    res.status(500).json({ error: 'Unable to load administrator statistics.', requestId });
  }
});

router.patch('/settings', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const { classDuesAmountNgn, supportEmail, supportOffice } = req.body || {};
  const parsedAmount = Number(classDuesAmountNgn);

  if (!Number.isInteger(parsedAmount) || parsedAmount < 0 || parsedAmount > 1000000) {
    logWarn('admin-settings', 'INVALID_DUES_AMOUNT', {
      requestId,
      adminId: req.authUser.id,
      classDuesAmountNgn,
    });
    res.status(400).json({ error: 'Class dues amount must be a valid whole Naira number.', requestId });
    return;
  }

  if (typeof supportEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail.trim())) {
    logWarn('admin-settings', 'INVALID_SUPPORT_EMAIL', {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(400).json({ error: 'Please provide a valid support email address.', requestId });
    return;
  }

  if (typeof supportOffice !== 'string' || !supportOffice.trim()) {
    logWarn('admin-settings', 'EMPTY_SUPPORT_OFFICE', {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(400).json({ error: 'Support office location cannot be empty.', requestId });
    return;
  }

  try {
    const cleanEmail = supportEmail.trim();
    const cleanOffice = supportOffice.trim();
    const { data, error } = await supabase
      .from('portal_settings')
      .update({
        class_dues_amount_ngn: parsedAmount,
        support_email: cleanEmail,
        support_office: cleanOffice,
        updated_by: req.authUser.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 1)
      .select('*')
      .single();

    if (error) {
      logError('admin-settings', 'UPDATE_FAILED', error, {
        requestId,
        adminId: req.authUser.id,
      });
      res.status(500).json({ error: `Failed to update portal settings: ${error.message}`, requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'SETTINGS_UPDATED',
      targetType: 'portal_settings',
      targetId: '1',
      outcome: 'SUCCESS',
      summary: `Updated portal settings: class dues ₦${parsedAmount}, support email ${cleanEmail}.`,
      details: {
        adminName: `${req.authUser.firstName} ${req.authUser.surname}`,
        class_dues_amount_ngn: parsedAmount,
        support_email: cleanEmail,
        support_office: cleanOffice,
      },
    });

    logInfo('admin-settings', 'SETTINGS_UPDATED', {
      requestId,
      adminId: req.authUser.id,
      classDuesAmountNgn: parsedAmount,
    });

    res.json({ settings: data });
  } catch (err) {
    logError('admin-settings', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(500).json({ error: 'Unable to save portal settings.', requestId });
  }
});

// List students with optional search & payment filter, plus safe code status metadata
router.get('/students', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const paymentStatus = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus.trim().toUpperCase() : 'ALL';

  try {
    let query = supabase
      .from('students')
      .select('id, user_id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status, created_at')
      .order('created_at', { ascending: false });

    if (paymentStatus && paymentStatus !== 'ALL') {
      query = query.eq('payment_status', paymentStatus);
    }

    const { data: students, error } = await query;
    if (error) {
      logError('admin-students', 'LIST_STUDENTS_FAILED', error, {
        requestId,
        adminId: req.authUser?.id || null,
        paymentStatus,
      });
      res.status(500).json({ error: 'Unable to fetch student registry.', requestId });
      return;
    }

    const { data: codes, error: codesErr } = await supabase
      .from('activation_codes')
      .select('id, student_id, code_type, expires_at, used_at, revoked_at, created_at')
      .order('created_at', { ascending: false });

    if (codesErr) {
      logError('admin-students', 'LIST_CODES_FAILED', codesErr, {
        requestId,
        adminId: req.authUser?.id || null,
      });
    }

    const activeActivationByStudent = new Map<string, {
      id: string;
      status: 'ACTIVE' | 'EXPIRED' | 'USED' | 'REVOKED';
      expires_at: string;
      created_at: string;
    }>();

    const nowMs = Date.now();
    for (const code of codes || []) {
      if (code.code_type !== 'ACTIVATION') continue;
      if (activeActivationByStudent.has(code.student_id)) continue;

      let status: 'ACTIVE' | 'EXPIRED' | 'USED' | 'REVOKED' = 'ACTIVE';
      if (code.used_at) status = 'USED';
      else if (code.revoked_at) status = 'REVOKED';
      else if (new Date(code.expires_at).getTime() <= nowMs) status = 'EXPIRED';

      activeActivationByStudent.set(code.student_id, {
        id: code.id,
        status,
        expires_at: code.expires_at,
        created_at: code.created_at,
      });
    }

    const filtered = (students || [])
      .filter((s) => {
        if (!search) return true;
        return (
          s.first_name.toLowerCase().includes(search) ||
          s.surname.toLowerCase().includes(search) ||
          (s.other_names || '').toLowerCase().includes(search) ||
          s.matric_number.toLowerCase().includes(search)
        );
      })
      .map((s) => {
        const codeInfo = activeActivationByStudent.get(s.id) || null;
        let readinessStatus:
          | 'READY_TO_VERIFY'
          | 'NEEDS_CODE'
          | 'UNPAID'
          | 'INELIGIBLE'
          | 'ACTIVATED'
          | 'SUSPENDED';
        if (s.activation_status === 'ACTIVATED') {
          readinessStatus = 'ACTIVATED';
        } else if (s.activation_status === 'SUSPENDED') {
          readinessStatus = 'SUSPENDED';
        } else if (!isCivilEngineeringDepartment(s.department || '') || s.level !== 100) {
          readinessStatus = 'INELIGIBLE';
        } else if (s.payment_status !== 'PAID') {
          readinessStatus = 'UNPAID';
        } else if (codeInfo?.status === 'ACTIVE') {
          readinessStatus = 'READY_TO_VERIFY';
        } else {
          readinessStatus = 'NEEDS_CODE';
        }

        return {
          ...s,
          activationCodeStatus: codeInfo,
          readinessStatus,
        };
      });

    res.json({ students: filtered });
  } catch (err) {
    logError('admin-students', 'LIST_STUDENTS_EXCEPTION', err, {
      requestId,
      adminId: req.authUser?.id || null,
    });
    res.status(500).json({ error: 'Unexpected error loading students.', requestId });
  }
});

// Add single student
router.post('/students', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const { firstName, surname, otherNames, matricNumber, department, level, paymentStatus } = req.body || {};
  if (
    typeof firstName !== 'string' ||
    typeof surname !== 'string' ||
    typeof matricNumber !== 'string' ||
    !firstName.trim() ||
    !surname.trim() ||
    !matricNumber.trim()
  ) {
    logWarn('admin-students-add', 'MISSING_REQUIRED_FIELDS', {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(400).json({ error: 'First name, surname, and matriculation number are required.', requestId });
    return;
  }

  const normalizedMatric = normalizeMatricNumber(matricNumber);
  if (normalizedMatric === ADMIN_MATRIC_NUMBER) {
    logWarn('admin-students-add', 'RESERVED_ADMIN_MATRIC_ATTEMPT', {
      requestId,
      adminId: req.authUser.id,
      matricNumber: normalizedMatric,
    });
    res.status(400).json({
      error: `Matriculation number ${ADMIN_MATRIC_NUMBER} is reserved for Administration.`,
      requestId,
    });
    return;
  }

  if (!isValidStudentMatricNumber(normalizedMatric)) {
    logWarn('admin-students-add', 'INVALID_MATRIC_FORMAT', {
      requestId,
      adminId: req.authUser.id,
      matricNumber: normalizedMatric,
    });
    res.status(400).json({
      error: 'Matriculation number must be 12 digits beginning with 260403010 (e.g. 260403010002).',
      requestId,
    });
    return;
  }

  const cleanFirstName = normalizePersonName(firstName);
  const cleanSurname = normalizePersonName(surname);
  const cleanOtherNames = typeof otherNames === 'string' ? normalizePersonName(otherNames) || null : null;
  const cleanDept = typeof department === 'string' && department.trim()
    ? canonicalizeDepartment(department)
    : 'Civil & Construction Engineering';
  const parsedLevel = Number(level || 100);
  const cleanPayment = paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';

  if (!cleanFirstName || !cleanSurname) {
    res.status(400).json({ error: 'First name and surname cannot be empty.', requestId });
    return;
  }

  if (![100, 200, 300, 400, 500].includes(parsedLevel)) {
    res.status(400).json({ error: 'Level must be 100, 200, 300, 400, or 500.', requestId });
    return;
  }

  try {
    const { data, error } = await supabase
      .from('students')
      .insert({
        first_name: cleanFirstName,
        surname: cleanSurname,
        other_names: cleanOtherNames,
        matric_number: normalizedMatric,
        department: cleanDept,
        level: parsedLevel,
        payment_status: cleanPayment,
        activation_status: 'NOT_ACTIVATED',
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        logWarn('admin-students-add', 'DUPLICATE_MATRIC_CONFLICT', {
          requestId,
          adminId: req.authUser.id,
          matricNumber: normalizedMatric,
        });
        res.status(409).json({
          error: `A student with matric number ${normalizedMatric} already exists.`,
          requestId,
        });
        return;
      }
      logError('admin-students-add', 'INSERT_FAILED', error, {
        requestId,
        adminId: req.authUser.id,
        matricNumber: normalizedMatric,
      });
      res.status(400).json({ error: error.message || 'Could not create student record.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'STUDENT_ADDED',
      targetType: 'student',
      targetId: data.id,
      outcome: 'SUCCESS',
      summary: `Added student ${data.first_name} ${data.surname} (${normalizedMatric}) with dues status ${cleanPayment}.`,
      details: {
        matric_number: normalizedMatric,
        full_name: `${data.first_name}${cleanOtherNames ? ` ${cleanOtherNames}` : ''} ${data.surname}`,
        department: cleanDept,
        level: parsedLevel,
        payment_status: cleanPayment,
      },
    });

    logInfo('admin-students-add', 'STUDENT_ADDED', {
      requestId,
      adminId: req.authUser.id,
      studentId: data.id,
      matricNumber: normalizedMatric,
    });

    res.status(201).json({ student: data, requestId });
  } catch (err) {
    logError('admin-students-add', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      matricNumber: normalizedMatric,
    });
    res.status(500).json({ error: 'Unable to save student record.', requestId });
  }
});

// CSV bulk import
router.post('/students/import-csv', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const { rows, confirmVerifiedPayments } = req.body || {};
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Provide at least one student row to import.', requestId });
    return;
  }

  if (rows.length > 500) {
    res.status(400).json({ error: 'Maximum 500 student rows per import batch.', requestId });
    return;
  }

  const { data: existingRows, error: existingErr } = await supabase
    .from('students')
    .select('matric_number');

  if (existingErr) {
    logError('admin-students-csv', 'EXISTING_MATRICS_QUERY_FAILED', existingErr, {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(500).json({ error: 'Unable to verify existing student records before import.', requestId });
    return;
  }

  const existingMatrics = new Set((existingRows || []).map((r) => normalizeMatricNumber(r.matric_number)));

  const toInsert: {
    first_name: string;
    surname: string;
    other_names: string | null;
    matric_number: string;
    department: string;
    level: number;
    payment_status: 'PAID' | 'UNPAID';
    activation_status: 'NOT_ACTIVATED';
  }[] = [];
  const skipped: { matricNumber: string; reason: string }[] = [];
  const seenBatchMatrics = new Set<string>();

  for (const row of rows) {
    const firstName = normalizePersonName(String(row?.first_name || ''));
    const surname = normalizePersonName(String(row?.surname || ''));
    const otherNames = normalizePersonName(String(row?.other_names || '')) || null;
    const matric = normalizeMatricNumber(String(row?.matric_number || ''));
    const rawDept = String(row?.department || '').trim();
    const dept = canonicalizeDepartment(rawDept);
    const levelNum = parseStudentLevel(row?.level);
    const csvPayment = String(row?.payment_status || 'UNPAID').trim().toUpperCase();

    if (!firstName || !surname || !matric) {
      skipped.push({ matricNumber: matric || 'MISSING', reason: 'Missing required name or matric number' });
      continue;
    }

    if (matric === ADMIN_MATRIC_NUMBER) {
      skipped.push({ matricNumber: matric, reason: 'Reserved administration matriculation number' });
      continue;
    }

    if (!isValidStudentMatricNumber(matric)) {
      skipped.push({ matricNumber: matric, reason: 'Must be 12 digits beginning with 260403010' });
      continue;
    }

    if (!isCivilEngineeringDepartment(dept)) {
      skipped.push({
        matricNumber: matric,
        reason: `Ineligible department "${dept}" (must be Civil & Construction Engineering)`,
      });
      continue;
    }

    if (levelNum !== 100) {
      skipped.push({
        matricNumber: matric,
        reason: `Ineligible level "${levelNum}" (only 100 Level is active on this portal)`,
      });
      continue;
    }

    if (existingMatrics.has(matric) || seenBatchMatrics.has(matric)) {
      skipped.push({ matricNumber: matric, reason: 'Duplicate matriculation number' });
      continue;
    }

    seenBatchMatrics.add(matric);
    const safePaymentStatus =
      confirmVerifiedPayments === true && csvPayment === 'PAID' ? 'PAID' : 'UNPAID';

    toInsert.push({
      first_name: firstName,
      surname,
      other_names: otherNames,
      matric_number: matric,
      department: dept,
      level: levelNum,
      payment_status: safePaymentStatus,
      activation_status: 'NOT_ACTIVATED',
    });
  }

  if (toInsert.length === 0) {
    logWarn('admin-students-csv', 'NO_VALID_ROWS', {
      requestId,
      adminId: req.authUser.id,
      totalRows: rows.length,
      skippedCount: skipped.length,
    });
    res.status(400).json({
      error: 'No valid new student records found to import.',
      importedCount: 0,
      skipped,
      requestId,
    });
    return;
  }

  try {
    const { data, error } = await supabase.from('students').insert(toInsert).select('id');
    if (error) {
      logError('admin-students-csv', 'BULK_INSERT_FAILED', error, {
        requestId,
        adminId: req.authUser.id,
        attemptedCount: toInsert.length,
      });
      res.status(400).json({ error: error.message || 'Bulk import failed.', requestId });
      return;
    }

    const importedCount = data?.length || 0;
    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'STUDENTS_CSV_IMPORTED',
      targetType: 'student_batch',
      targetId: null,
      outcome: 'SUCCESS',
      summary: `Imported ${importedCount} student(s) via CSV (${skipped.length} skipped, confirmVerifiedPayments=${Boolean(confirmVerifiedPayments)}).`,
      details: {
        importedCount,
        skippedCount: skipped.length,
        confirmVerifiedPayments: Boolean(confirmVerifiedPayments),
        skippedSample: skipped.slice(0, 10),
      },
    });

    logInfo('admin-students-csv', 'CSV_IMPORTED', {
      requestId,
      adminId: req.authUser.id,
      importedCount,
      skippedCount: skipped.length,
    });

    res.status(201).json({
      importedCount,
      skipped,
      requestId,
    });
  } catch (err) {
    logError('admin-students-csv', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(500).json({ error: 'Unexpected error importing CSV records.', requestId });
  }
});

// Edit student or suspend/reactivate
router.patch('/students/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const studentId = req.params.id;
  const { firstName, surname, otherNames, department, level, activationStatus, paymentStatus } =
    req.body || {};

  try {
    const { data: existing, error: findErr } = await supabase
      .from('students')
      .select('*')
      .eq('id', studentId)
      .maybeSingle();

    if (findErr) {
      logError('admin-students-patch', 'FIND_STUDENT_FAILED', findErr, {
        requestId,
        adminId: req.authUser.id,
        studentId,
      });
      res.status(500).json({ error: 'Failed to look up student record.', requestId });
      return;
    }

    if (!existing) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const profileUpdates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof firstName === 'string' && normalizePersonName(firstName)) {
      const cleanFirst = normalizePersonName(firstName);
      updates.first_name = cleanFirst;
      profileUpdates.first_name = cleanFirst;
    }
    if (typeof surname === 'string' && normalizePersonName(surname)) {
      const cleanLast = normalizePersonName(surname);
      updates.surname = cleanLast;
      profileUpdates.surname = cleanLast;
    }
    if (otherNames !== undefined) {
      updates.other_names = typeof otherNames === 'string' ? normalizePersonName(otherNames) || null : null;
    }
    if (typeof department === 'string' && department.trim()) {
      updates.department = canonicalizeDepartment(department);
    }
    if (level !== undefined && [100, 200, 300, 400, 500].includes(Number(level))) {
      updates.level = Number(level);
    }
    if (
      paymentStatus === 'PAID' ||
      paymentStatus === 'UNPAID' ||
      paymentStatus === 'PENDING' ||
      paymentStatus === 'REJECTED'
    ) {
      updates.payment_status = paymentStatus;
    }

    if (activationStatus === 'SUSPENDED' || activationStatus === 'ACTIVATED') {
      if (activationStatus === 'ACTIVATED' && !existing.user_id) {
        res.status(400).json({ error: 'Cannot mark an unactivated student as activated.', requestId });
        return;
      }
      updates.activation_status = activationStatus;
      profileUpdates.is_active = activationStatus === 'ACTIVATED';
    }

    if (existing.user_id && Object.keys(profileUpdates).length > 1) {
      const { error: profErr } = await supabase
        .from('profiles')
        .update(profileUpdates)
        .eq('id', existing.user_id);
      if (profErr) {
        logError('admin-students-patch', 'PROFILE_SYNC_FAILED', profErr, {
          requestId,
          studentId,
          userId: existing.user_id,
        });
      }
    }

    const { data, error } = await supabase
      .from('students')
      .update(updates)
      .eq('id', studentId)
      .select('*')
      .single();

    if (error) {
      logError('admin-students-patch', 'UPDATE_FAILED', error, {
        requestId,
        adminId: req.authUser.id,
        studentId,
      });
      res.status(400).json({ error: 'Failed to update student record.', requestId });
      return;
    }

    const action = activationStatus === 'SUSPENDED'
      ? 'STUDENT_SUSPENDED'
      : activationStatus === 'ACTIVATED'
        ? 'STUDENT_REACTIVATED'
        : 'STUDENT_UPDATED';

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action,
      targetType: 'student',
      targetId: studentId,
      outcome: 'SUCCESS',
      summary: `${action.replace(/_/g, ' ')} for ${existing.first_name} ${existing.surname} (${existing.matric_number}).`,
      details: {
        matric_number: existing.matric_number,
        previousStatus: existing.activation_status,
        updates,
      },
    });

    res.json({ student: data, requestId });
  } catch (err) {
    logError('admin-students-patch', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({ error: 'Unable to update student record.', requestId });
  }
});

// Quick 1-click Paid / Unpaid status switcher (works locally & on Vercel without mandatory receipt)
router.patch('/students/:id/payment-status', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const studentId = req.params.id;
  const {
    paymentStatus,
    transactionId,
    receiptReference,
    amountNgn,
    paymentDate,
    notes,
    receiptBucket,
    receiptPath,
    receiptMimeType,
    receiptFileName,
  } = req.body || {};

  if (
    paymentStatus !== 'PAID' &&
    paymentStatus !== 'UNPAID' &&
    paymentStatus !== 'PENDING' &&
    paymentStatus !== 'REJECTED'
  ) {
    res.status(400).json({
      error: 'Payment status must be PAID, UNPAID, PENDING, or REJECTED.',
      requestId,
    });
    return;
  }

  let cleanReceiptBucket: string | null = null;
  let cleanReceiptPath: string | null = null;
  let cleanReceiptMime: string | null = null;
  let cleanReceiptFileName: string | null = null;

  if (typeof receiptPath === 'string' && receiptPath.trim()) {
    const trimmedPath = receiptPath.trim();
    if (
      receiptBucket !== 'payment-receipts' ||
      !isValidStoragePath(trimmedPath) ||
      !trimmedPath.startsWith('receipts/')
    ) {
      res.status(400).json({ error: 'Invalid payment receipt attachment reference.', requestId });
      return;
    }
    cleanReceiptBucket = 'payment-receipts';
    cleanReceiptPath = trimmedPath;
    cleanReceiptMime =
      typeof receiptMimeType === 'string' && receiptMimeType.trim()
        ? receiptMimeType.trim().toLowerCase().split(';')[0]
        : 'image/jpeg';
    cleanReceiptFileName =
      typeof receiptFileName === 'string' && receiptFileName.trim()
        ? sanitizeUploadFileName(receiptFileName)
        : 'payment-receipt';
  }

  try {
    const { data: student, error: findErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, payment_status, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (findErr) {
      logError('admin-payment-status', 'FIND_STUDENT_FAILED', findErr, { requestId, studentId });
      res.status(500).json({ error: 'Failed to look up student record.', requestId });
      return;
    }

    if (!student) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    const { data: updatedStudent, error: updateErr } = await supabase
      .from('students')
      .update({
        payment_status: paymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId)
      .select('*')
      .single();

    if (updateErr) {
      logError('admin-payment-status', 'UPDATE_FAILED', updateErr, {
        requestId,
        studentId,
        paymentStatus,
      });
      res.status(400).json({ error: updateErr.message || 'Unable to update payment status.', requestId });
      return;
    }

    const rawTx =
      typeof transactionId === 'string' && transactionId.trim()
        ? transactionId.trim().slice(0, 120)
        : typeof receiptReference === 'string' && receiptReference.trim()
          ? receiptReference.trim().slice(0, 120)
          : null;

    let paymentRecord: Record<string, unknown> | null = null;
    if ((paymentStatus === 'PAID' || paymentStatus === 'REJECTED') && (rawTx || cleanReceiptPath)) {
      const today =
        typeof paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
          ? paymentDate
          : new Date().toISOString().slice(0, 10);
      const parsedAmount =
        amountNgn !== undefined && Number.isInteger(Number(amountNgn)) && Number(amountNgn) >= 0
          ? Number(amountNgn)
          : 500;
      const fallbackRef =
        rawTx || `RECEIPT-IMG-${today.replace(/-/g, '')}`;
      const decision = paymentStatus === 'PAID' ? 'APPROVED' : 'REJECTED';

      const fullInsert = await supabase
        .from('payments')
        .insert({
          student_id: studentId,
          amount_ngn: parsedAmount,
          payment_date: today,
          receipt_reference: fallbackRef,
          transaction_id: rawTx,
          receipt_bucket: cleanReceiptBucket,
          receipt_path: cleanReceiptPath,
          receipt_mime_type: cleanReceiptMime,
          receipt_file_name: cleanReceiptFileName,
          status: decision,
          notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
          recorded_by: req.authUser.id,
        })
        .select('*')
        .single();

      if (fullInsert.error && isSchemaUpgradeMissingError(fullInsert.error)) {
        const baseInsert = await supabase
          .from('payments')
          .insert({
            student_id: studentId,
            amount_ngn: parsedAmount,
            payment_date: today,
            receipt_reference: fallbackRef,
            status: decision,
            notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
            recorded_by: req.authUser.id,
          })
          .select('*')
          .single();

        if (baseInsert.data) {
          paymentRecord = baseInsert.data;
          if (cleanReceiptPath && cleanReceiptBucket) {
            await supabase.from('media_items').insert({
              title: cleanReceiptFileName || 'Payment Receipt',
              description: rawTx || fallbackRef,
              category: `payment:${baseInsert.data.id}`,
              media_type: cleanReceiptMime?.startsWith('image/') ? 'image' : 'poster',
              storage_bucket: cleanReceiptBucket,
              storage_path: cleanReceiptPath,
              mime_type: cleanReceiptMime || 'image/jpeg',
              uploaded_by: req.authUser.id,
            });
          }
        }
      } else if (fullInsert.data) {
        paymentRecord = fullInsert.data;
      }
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'PAYMENT_STATUS_CHANGED',
      targetType: 'student',
      targetId: studentId,
      outcome: 'SUCCESS',
      summary: `Changed payment status for ${student.first_name} ${student.surname} (${student.matric_number}) from ${student.payment_status} to ${paymentStatus}.`,
      details: {
        matric_number: student.matric_number,
        previousPaymentStatus: student.payment_status,
        newPaymentStatus: paymentStatus,
        transactionId: rawTx,
        hasReceiptAttachment: Boolean(cleanReceiptPath),
      },
    });

    res.json({
      student: updatedStudent,
      paymentStatus,
      payment: paymentRecord,
      requestId,
    });
  } catch (err) {
    logError('admin-payment-status', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({ error: 'Unexpected error updating payment status.', requestId });
  }
});

// Record and approve/reject manual class dues payment (transaction ID & receipt image optional)
router.post('/students/:id/payments', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const studentId = req.params.id;
  const {
    amountNgn,
    paymentDate,
    receiptReference,
    transactionId,
    status,
    notes,
    receiptBucket,
    receiptPath,
    receiptMimeType,
    receiptFileName,
  } = req.body || {};

  const parsedAmount = Number(amountNgn);
  const paymentDecision = status === 'REJECTED' ? 'REJECTED' : 'APPROVED';

  if (!Number.isInteger(parsedAmount) || parsedAmount < 0) {
    res.status(400).json({ error: 'Payment amount must be a valid whole Naira number.', requestId });
    return;
  }

  if (typeof paymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    res.status(400).json({ error: 'Payment date must be in YYYY-MM-DD format.', requestId });
    return;
  }

  const cleanTransactionId =
    typeof transactionId === 'string' && transactionId.trim()
      ? transactionId.trim().slice(0, 120)
      : typeof receiptReference === 'string' && receiptReference.trim()
        ? receiptReference.trim().slice(0, 120)
        : null;

  let cleanReceiptBucket: string | null = null;
  let cleanReceiptPath: string | null = null;
  let cleanReceiptMime: string | null = null;
  let cleanReceiptFileName: string | null = null;

  if (typeof receiptPath === 'string' && receiptPath.trim()) {
    const trimmedPath = receiptPath.trim();
    if (
      receiptBucket !== 'payment-receipts' ||
      !isValidStoragePath(trimmedPath) ||
      !trimmedPath.startsWith('receipts/')
    ) {
      res.status(400).json({ error: 'Invalid payment receipt file reference.', requestId });
      return;
    }
    cleanReceiptBucket = 'payment-receipts';
    cleanReceiptPath = trimmedPath;
    cleanReceiptMime =
      typeof receiptMimeType === 'string' && receiptMimeType.trim()
        ? receiptMimeType.trim().toLowerCase().split(';')[0]
        : 'image/jpeg';
    cleanReceiptFileName =
      typeof receiptFileName === 'string' && receiptFileName.trim()
        ? sanitizeUploadFileName(receiptFileName)
        : 'payment-receipt';
  }

  try {
    const { data: student, error: findError } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number')
      .eq('id', studentId)
      .maybeSingle();

    if (findError) {
      logError('admin-payments', 'FIND_STUDENT_FAILED', findError, { requestId, studentId });
      res.status(500).json({ error: 'Failed to load student record.', requestId });
      return;
    }

    if (!student) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    // payments.receipt_reference is NOT NULL in 001_initial_schema.sql, so provide a clean non-null reference if omitted
    const cleanReceipt =
      cleanTransactionId ||
      (cleanReceiptPath
        ? `RECEIPT-${paymentDate.replace(/-/g, '')}`
        : `MANUAL-${paymentDate.replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`);

    let paymentRecord: Record<string, unknown> | null = null;
    let usedCompanionFallback = false;

    const fullInsert = await supabase
      .from('payments')
      .insert({
        student_id: studentId,
        amount_ngn: parsedAmount,
        payment_date: paymentDate,
        receipt_reference: cleanReceipt,
        transaction_id: cleanTransactionId,
        receipt_bucket: cleanReceiptBucket,
        receipt_path: cleanReceiptPath,
        receipt_mime_type: cleanReceiptMime,
        receipt_file_name: cleanReceiptFileName,
        status: paymentDecision,
        notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
        recorded_by: req.authUser.id,
      })
      .select('*')
      .single();

    if (fullInsert.error && isSchemaUpgradeMissingError(fullInsert.error)) {
      usedCompanionFallback = true;
      const baseInsert = await supabase
        .from('payments')
        .insert({
          student_id: studentId,
          amount_ngn: parsedAmount,
          payment_date: paymentDate,
          receipt_reference: cleanReceipt,
          status: paymentDecision,
          notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
          recorded_by: req.authUser.id,
        })
        .select('*')
        .single();

      if (baseInsert.error || !baseInsert.data) {
        logError('admin-payments', 'INSERT_BASE_PAYMENT_FAILED', baseInsert.error, {
          requestId,
          adminId: req.authUser.id,
          studentId,
        });
        res.status(400).json({ error: baseInsert.error?.message || 'Unable to record payment.', requestId });
        return;
      }

      paymentRecord = baseInsert.data;

      if (cleanReceiptPath && cleanReceiptBucket) {
        const { error: compErr } = await supabase.from('media_items').insert({
          title: cleanReceiptFileName || 'Payment Receipt',
          description: cleanTransactionId || cleanReceipt,
          category: `payment:${baseInsert.data.id}`,
          media_type: cleanReceiptMime?.startsWith('image/') ? 'image' : 'poster',
          storage_bucket: cleanReceiptBucket,
          storage_path: cleanReceiptPath,
          mime_type: cleanReceiptMime || 'image/jpeg',
          uploaded_by: req.authUser.id,
        });
        if (compErr) {
          logWarn('admin-payments', 'COMPANION_RECEIPT_INSERT_FAILED', {
            requestId,
            paymentId: baseInsert.data.id,
            error: compErr.message,
          });
        }
      }
    } else if (fullInsert.error || !fullInsert.data) {
      logError('admin-payments', 'INSERT_PAYMENT_FAILED', fullInsert.error, {
        requestId,
        adminId: req.authUser.id,
        studentId,
      });
      res.status(400).json({ error: fullInsert.error?.message || 'Unable to record payment.', requestId });
      return;
    } else {
      paymentRecord = fullInsert.data;
    }

    if (!paymentRecord) {
      res.status(500).json({ error: 'Payment record could not be confirmed.', requestId });
      return;
    }

    const nextStudentPaymentStatus = paymentDecision === 'APPROVED' ? 'PAID' : 'REJECTED';
    const { error: stuPayErr } = await supabase
      .from('students')
      .update({
        payment_status: nextStudentPaymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId);

    if (stuPayErr) {
      logError('admin-payments', 'STUDENT_PAYMENT_STATUS_UPDATE_FAILED', stuPayErr, {
        requestId,
        studentId,
      });
    }

    const receiptSignedUrl = cleanReceiptBucket && cleanReceiptPath
      ? await createSignedReadUrl(supabase, cleanReceiptBucket, cleanReceiptPath, 3600)
      : null;

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: paymentDecision === 'APPROVED' ? 'PAYMENT_APPROVED' : 'PAYMENT_REJECTED',
      targetType: 'payment',
      targetId: String(paymentRecord.id),
      outcome: 'SUCCESS',
      summary: `${paymentDecision === 'APPROVED' ? 'Approved' : 'Rejected'} ₦${parsedAmount} class dues for ${student.first_name} ${student.surname} (${student.matric_number})${cleanTransactionId ? `, ref ${cleanTransactionId}` : ''}${cleanReceiptPath ? ' with receipt file' : ''}.`,
      details: {
        student_id: studentId,
        matric_number: student.matric_number,
        amount_ngn: parsedAmount,
        payment_date: paymentDate,
        receipt_reference: cleanReceipt,
        transaction_id: cleanTransactionId,
        hasReceiptAttachment: Boolean(cleanReceiptPath),
        usedCompanionFallback,
        decision: paymentDecision,
      },
    });

    res.status(201).json({
      payment: {
        ...paymentRecord,
        transaction_id: cleanTransactionId,
        receipt_bucket: cleanReceiptBucket,
        receipt_path: cleanReceiptPath,
        receipt_mime_type: cleanReceiptMime,
        receipt_file_name: cleanReceiptFileName,
        receipt_signed_url: receiptSignedUrl,
      },
      paymentStatus: nextStudentPaymentStatus,
      requestId,
    });
  } catch (err) {
    logError('admin-payments', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({ error: 'Unexpected error recording payment.', requestId });
  }
});

router.get('/payments', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    let rows: Record<string, unknown>[] = [];

    const fullQuery = await supabase
      .from('payments')
      .select(`
        id,
        amount_ngn,
        payment_date,
        receipt_reference,
        transaction_id,
        receipt_bucket,
        receipt_path,
        receipt_mime_type,
        receipt_file_name,
        status,
        notes,
        created_at,
        students ( id, first_name, surname, matric_number )
      `)
      .order('created_at', { ascending: false })
      .limit(100);

    if (fullQuery.error && isSchemaUpgradeMissingError(fullQuery.error)) {
      const baseQuery = await supabase
        .from('payments')
        .select(`
          id,
          amount_ngn,
          payment_date,
          receipt_reference,
          status,
          notes,
          created_at,
          students ( id, first_name, surname, matric_number )
        `)
        .order('created_at', { ascending: false })
        .limit(100);

      if (baseQuery.error) {
        logError('admin-payments', 'LIST_PAYMENTS_FAILED', baseQuery.error, { requestId });
        res.status(500).json({ error: 'Unable to load payment history.', requestId });
        return;
      }
      rows = (baseQuery.data || []) as Record<string, unknown>[];
    } else if (fullQuery.error) {
      logError('admin-payments', 'LIST_PAYMENTS_FAILED', fullQuery.error, { requestId });
      res.status(500).json({ error: 'Unable to load payment history.', requestId });
      return;
    } else {
      rows = (fullQuery.data || []) as Record<string, unknown>[];
    }

    const { data: companionReceipts } = await supabase
      .from('media_items')
      .select('category, title, description, storage_bucket, storage_path, mime_type')
      .like('category', 'payment:%');

    const companionMap = new Map<
      string,
      {
        title: string;
        description: string | null;
        storage_bucket: string;
        storage_path: string;
        mime_type: string;
      }
    >();
    for (const item of companionReceipts || []) {
      const id = String(item.category || '').replace(/^payment:/, '');
      if (id) companionMap.set(id, item);
    }

    const hydrated = await Promise.all(
      rows.map(async (row) => {
        const comp = companionMap.get(String(row.id || ''));
        const bucket = (row.receipt_bucket as string | null) || comp?.storage_bucket || null;
        const storagePath = (row.receipt_path as string | null) || comp?.storage_path || null;
        const mimeType = (row.receipt_mime_type as string | null) || comp?.mime_type || null;
        const fileName = (row.receipt_file_name as string | null) || comp?.title || null;
        const txId = (row.transaction_id as string | null) || comp?.description || null;

        const signedUrl =
          bucket && storagePath && bucket !== 'external-url' && bucket !== 'timetable-record'
            ? await createSignedReadUrl(supabase, bucket, storagePath, 3600)
            : null;

        return {
          ...row,
          transaction_id: txId,
          receipt_bucket: bucket,
          receipt_path: storagePath,
          receipt_mime_type: mimeType,
          receipt_file_name: fileName,
          receipt_signed_url: signedUrl,
        };
      }),
    );

    res.json({ payments: hydrated });
  } catch (err) {
    logError('admin-payments', 'LIST_PAYMENTS_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error loading payments.', requestId });
  }
});

router.post('/students/:id/activation-code', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const envCfg = getEnvConfig();
  if (!envCfg.codePepperConfigured) {
    logError(
      'admin-activation-code',
      'CODE_PEPPER_NOT_CONFIGURED',
      new Error('CODE_PEPPER is not set in server environment variables'),
      { requestId, adminId: req.authUser.id, studentId: req.params.id, vercel: Boolean(process.env.VERCEL) },
    );
    res.status(503).json({
      error:
        'CODE_PEPPER is not configured in server environment variables. Set a persistent secret as CODE_PEPPER in AI Studio Secrets and Vercel Environment Variables, restart/redeploy, and then generate activation codes.',
      requestId,
    });
    return;
  }

  const studentId = req.params.id;

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, department, level, payment_status, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr) {
      logError('admin-activation-code', 'STUDENT_LOOKUP_FAILED', studentErr, { requestId, studentId });
      res.status(500).json({ error: 'Unable to look up student record.', requestId });
      return;
    }

    if (!student) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    if (student.payment_status !== 'PAID') {
      res.status(400).json({
        error: 'Class dues must be approved as PAID before generating an activation code.',
        requestId,
      });
      return;
    }

    if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
      res.status(400).json({
        error: 'Activation codes can only be issued for 100-level Civil & Construction Engineering students.',
        requestId,
      });
      return;
    }

    if (student.activation_status === 'ACTIVATED') {
      res.status(400).json({
        error: 'This student account is already activated. Generate a password recovery code instead if needed.',
        requestId,
      });
      return;
    }

    const { data: existingActive } = await supabase
      .from('activation_codes')
      .select('id, expires_at')
      .eq('student_id', studentId)
      .eq('code_type', 'ACTIVATION')
      .is('used_at', null)
      .is('revoked_at', null)
      .maybeSingle();

    if (existingActive) {
      if (new Date(existingActive.expires_at).getTime() <= Date.now()) {
        await supabase
          .from('activation_codes')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', existingActive.id);
      } else {
        res.status(409).json({
          error: 'An unused activation code already exists for this student. Use Revoke & Replace to issue a new code.',
          requestId,
        });
        return;
      }
    }

    const generated = await insertUniqueActivationCode(
      studentId,
      'ACTIVATION',
      req.authUser.id,
      requestId,
    );

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ACTIVATION_CODE_GENERATED',
      targetType: 'student',
      targetId: studentId,
      outcome: 'SUCCESS',
      summary: `Generated single-use activation code (30-day expiry) for ${student.first_name} ${student.surname} (${student.matric_number}).`,
      details: {
        matric_number: student.matric_number,
        code_id: generated.codeRecord.id,
        expires_at: generated.codeRecord.expires_at,
      },
    });

    res.status(201).json({
      plaintextCode: generated.plaintextCode,
      expiresAt: generated.codeRecord.expires_at,
      student: {
        id: student.id,
        firstName: student.first_name,
        surname: student.surname,
        matricNumber: student.matric_number,
      },
      requestId,
    });
  } catch (err) {
    logError('admin-activation-code', 'GENERATE_FAILED', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to generate activation code.',
      requestId,
    });
  }
});

router.post('/students/:id/activation-code/revoke', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const studentId = req.params.id;
  const replace = req.body?.replace === true;
  const rawCodeType = typeof req.body?.codeType === 'string' ? req.body.codeType.toUpperCase() : 'ACTIVATION';
  const targetCodeType: 'ACTIVATION' | 'RECOVERY' | 'ALL' =
    rawCodeType === 'RECOVERY' || rawCodeType === 'ALL' ? rawCodeType : 'ACTIVATION';

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, department, level, payment_status, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr) {
      logError('admin-activation-code-revoke', 'STUDENT_LOOKUP_FAILED', studentErr, {
        requestId,
        studentId,
      });
      res.status(500).json({ error: 'Unable to look up student record.', requestId });
      return;
    }

    if (!student) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    const nowIso = new Date().toISOString();
    let revokeQuery = supabase
      .from('activation_codes')
      .update({ revoked_at: nowIso })
      .eq('student_id', studentId)
      .is('used_at', null)
      .is('revoked_at', null);

    if (targetCodeType === 'ALL') {
      revokeQuery = revokeQuery.in('code_type', ['ACTIVATION', 'RECOVERY']);
    } else {
      revokeQuery = revokeQuery.eq('code_type', targetCodeType);
    }

    const { data: revokedRows, error: revokeErr } = await revokeQuery.select('id');

    if (revokeErr) {
      logError('admin-activation-code-revoke', 'REVOKE_FAILED', revokeErr, {
        requestId,
        studentId,
        targetCodeType,
      });
      res.status(500).json({ error: 'Unable to revoke existing code.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: targetCodeType === 'RECOVERY' ? 'RECOVERY_CODE_REVOKED' : 'ACTIVATION_CODE_REVOKED',
      targetType: 'student',
      targetId: studentId,
      outcome: 'REVOKED',
      summary: `Revoked ${revokedRows?.length || 0} unused ${targetCodeType.toLowerCase()} code(s) for ${student.first_name} ${student.surname} (${student.matric_number}).`,
      details: {
        matric_number: student.matric_number,
        codeType: targetCodeType,
        revokedCount: revokedRows?.length || 0,
        replaced: replace,
      },
    });

    if (!replace) {
      res.json({
        revokedCount: revokedRows?.length || 0,
        plaintextCode: null,
        requestId,
      });
      return;
    }

    const replacementType: 'ACTIVATION' | 'RECOVERY' =
      targetCodeType === 'RECOVERY' ? 'RECOVERY' : 'ACTIVATION';

    if (replacementType === 'ACTIVATION') {
      if (student.payment_status !== 'PAID') {
        res.status(400).json({
          error: 'Previous code revoked, but replacement requires approved PAID class dues.',
          requestId,
        });
        return;
      }

      if (student.activation_status === 'ACTIVATED') {
        res.status(400).json({
          error: 'Cannot issue activation replacement because account is already activated.',
          requestId,
        });
        return;
      }
    } else if (student.activation_status !== 'ACTIVATED') {
      res.status(400).json({
        error: 'Previous code revoked, but recovery replacement requires an already-activated student.',
        requestId,
      });
      return;
    }

    const envCfg = getEnvConfig();
    if (!envCfg.codePepperConfigured) {
      logError(
        'admin-activation-code-revoke',
        'CODE_PEPPER_NOT_CONFIGURED',
        new Error('CODE_PEPPER is not set in server environment variables'),
        { requestId, adminId: req.authUser.id, studentId, vercel: Boolean(process.env.VERCEL) },
      );
      res.status(503).json({
        error:
          'Previous code revoked, but a replacement code cannot be generated until CODE_PEPPER is configured in AI Studio Secrets and Vercel Environment Variables and restarted/redeployed.',
        requestId,
      });
      return;
    }

    const generated = await insertUniqueActivationCode(
      studentId,
      replacementType,
      req.authUser.id,
      requestId,
    );

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ACTIVATION_CODE_REPLACED',
      targetType: 'student',
      targetId: studentId,
      outcome: 'SUCCESS',
      summary: `Issued replacement single-use activation code for ${student.first_name} ${student.surname} (${student.matric_number}).`,
      details: {
        matric_number: student.matric_number,
        code_id: generated.codeRecord.id,
        expires_at: generated.codeRecord.expires_at,
      },
    });

    res.status(201).json({
      revokedCount: revokedRows?.length || 0,
      plaintextCode: generated.plaintextCode,
      expiresAt: generated.codeRecord.expires_at,
      student: {
        id: student.id,
        firstName: student.first_name,
        surname: student.surname,
        matricNumber: student.matric_number,
      },
      requestId,
    });
  } catch (err) {
    logError('admin-activation-code-revoke', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to revoke and replace activation code.',
      requestId,
    });
  }
});

router.post('/students/:id/recovery-code', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const envCfg = getEnvConfig();
  if (!envCfg.codePepperConfigured) {
    logError(
      'admin-recovery-code',
      'CODE_PEPPER_NOT_CONFIGURED',
      new Error('CODE_PEPPER is not set in server environment variables'),
      { requestId, adminId: req.authUser.id, studentId: req.params.id, vercel: Boolean(process.env.VERCEL) },
    );
    res.status(503).json({
      error:
        'CODE_PEPPER is not configured in server environment variables. Add a persistent secret as CODE_PEPPER in AI Studio Secrets and Vercel Environment Variables, restart/redeploy, and then generate recovery codes.',
      requestId,
    });
    return;
  }

  const studentId = req.params.id;
  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr) {
      logError('admin-recovery-code', 'STUDENT_LOOKUP_FAILED', studentErr, { requestId, studentId });
      res.status(500).json({ error: 'Unable to look up student record.', requestId });
      return;
    }

    if (!student) {
      res.status(404).json({ error: 'Student record not found.', requestId });
      return;
    }

    if (student.activation_status !== 'ACTIVATED') {
      res.status(400).json({
        error: 'Recovery codes are only for already-activated student accounts.',
        requestId,
      });
      return;
    }

    await supabase
      .from('activation_codes')
      .update({ revoked_at: new Date().toISOString() })
      .eq('student_id', studentId)
      .eq('code_type', 'RECOVERY')
      .is('used_at', null)
      .is('revoked_at', null);

    const generated = await insertUniqueActivationCode(
      studentId,
      'RECOVERY',
      req.authUser.id,
      requestId,
    );

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'RECOVERY_CODE_GENERATED',
      targetType: 'student',
      targetId: studentId,
      outcome: 'SUCCESS',
      summary: `Generated single-use password recovery code for ${student.first_name} ${student.surname} (${student.matric_number}).`,
      details: {
        matric_number: student.matric_number,
        code_id: generated.codeRecord.id,
        expires_at: generated.codeRecord.expires_at,
      },
    });

    res.status(201).json({
      plaintextCode: generated.plaintextCode,
      expiresAt: generated.codeRecord.expires_at,
      student: {
        id: student.id,
        firstName: student.first_name,
        surname: student.surname,
        matricNumber: student.matric_number,
      },
      requestId,
    });
  } catch (err) {
    logError('admin-recovery-code', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
      studentId,
    });
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to generate recovery code.',
      requestId,
    });
  }
});

router.post('/codes/revoke-all-unused', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const nowIso = new Date().toISOString();
    const { data: revokedRows, error } = await supabase
      .from('activation_codes')
      .update({ revoked_at: nowIso })
      .is('used_at', null)
      .is('revoked_at', null)
      .select('id, code_type');

    if (error) {
      logError('admin-codes-bulk-revoke', 'REVOKE_ALL_FAILED', error, {
        requestId,
        adminId: req.authUser.id,
      });
      res.status(500).json({ error: 'Unable to revoke unused codes.', requestId });
      return;
    }

    const revoked = revokedRows || [];
    const activationCount = revoked.filter((r) => r.code_type === 'ACTIVATION').length;
    const recoveryCount = revoked.filter((r) => r.code_type === 'RECOVERY').length;

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ALL_UNUSED_CODES_REVOKED',
      targetType: 'activation_code_batch',
      targetId: null,
      outcome: 'REVOKED',
      summary: `Revoked ${revoked.length} unused code(s) (${activationCount} activation, ${recoveryCount} recovery) while preserving used history.`,
      details: {
        revokedCount: revoked.length,
        activationCount,
        recoveryCount,
      },
    });

    logInfo('admin-codes-bulk-revoke', 'ALL_UNUSED_CODES_REVOKED', {
      requestId,
      adminId: req.authUser.id,
      revokedCount: revoked.length,
      activationCount,
      recoveryCount,
    });

    res.json({
      revokedCount: revoked.length,
      activationCount,
      recoveryCount,
      requestId,
    });
  } catch (err) {
    logError('admin-codes-bulk-revoke', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      adminId: req.authUser.id,
    });
    res.status(500).json({ error: 'Unexpected error revoking unused codes.', requestId });
  }
});

export default router;
