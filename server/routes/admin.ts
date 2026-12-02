import { Router, type Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.ts';
import { requireAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  ADMIN_MATRIC_NUMBER,
  computeExpiryIso,
  generateReadableActivationCode,
  hashActivationCode,
  isCivilEngineeringDepartment,
  isValidStudentMatricNumber,
  normalizeMatricNumber,
} from '../utils/activationCode.ts';

const router = Router();

router.use(requireAdmin);

async function insertUniqueActivationCode(
  studentId: string,
  codeType: 'ACTIVATION' | 'RECOVERY',
  adminUserId: string,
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

    // Retry only if hash collided (Postgres unique violation 23505 on code_hash)
    const msg = (error?.message || '').toLowerCase();
    if (error?.code === '23505' && msg.includes('hash')) {
      continue;
    }

    throw new Error(error?.message || 'Unable to generate activation code.');
  }

  throw new Error('Could not generate a unique activation code. Please try again.');
}

router.get('/overview', async (_req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.' });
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
        .select('id, action, target_type, target_id, details, created_at')
        .order('created_at', { ascending: false })
        .limit(15),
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
      settings: settingsRes.data || null,
      auditLogs: auditLogsRes.data || [],
    });
  } catch {
    res.status(500).json({ error: 'Unable to load administrator statistics.' });
  }
});

router.patch('/settings', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const { classDuesAmountNgn, supportEmail, supportOffice } = req.body || {};
  const parsedAmount = Number(classDuesAmountNgn);

  if (!Number.isInteger(parsedAmount) || parsedAmount < 0 || parsedAmount > 1000000) {
    res.status(400).json({ error: 'Class dues amount must be a valid whole Naira number.' });
    return;
  }

  if (typeof supportEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail.trim())) {
    res.status(400).json({ error: 'Please provide a valid support email address.' });
    return;
  }

  if (typeof supportOffice !== 'string' || !supportOffice.trim()) {
    res.status(400).json({ error: 'Support office location cannot be empty.' });
    return;
  }

  try {
    const { data, error } = await supabase
      .from('portal_settings')
      .update({
        class_dues_amount_ngn: parsedAmount,
        support_email: supportEmail.trim(),
        support_office: supportOffice.trim(),
        updated_by: req.authUser.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 1)
      .select('*')
      .single();

    if (error) {
      res.status(500).json({ error: 'Failed to update portal settings.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'SETTINGS_UPDATED',
      target_type: 'portal_settings',
      target_id: '1',
      details: { class_dues_amount_ngn: parsedAmount },
      ip_address: req.ip || null,
    });

    res.json({ settings: data });
  } catch {
    res.status(500).json({ error: 'Unable to save portal settings.' });
  }
});

// List students with optional search & payment filter, plus safe code status metadata (never hashes or plaintext)
router.get('/students', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.' });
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
      res.status(500).json({ error: 'Unable to fetch student registry.' });
      return;
    }

    const { data: codes } = await supabase
      .from('activation_codes')
      .select('id, student_id, code_type, expires_at, used_at, revoked_at, created_at')
      .order('created_at', { ascending: false });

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
      .map((s) => ({
        ...s,
        activationCodeStatus: activeActivationByStudent.get(s.id) || null,
      }));

    res.json({ students: filtered });
  } catch {
    res.status(500).json({ error: 'Unexpected error loading students.' });
  }
});

// Add single student
router.post('/students', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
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
    res.status(400).json({ error: 'First name, surname, and matriculation number are required.' });
    return;
  }

  const normalizedMatric = normalizeMatricNumber(matricNumber);
  if (normalizedMatric === ADMIN_MATRIC_NUMBER) {
    res.status(400).json({
      error: `Matriculation number ${ADMIN_MATRIC_NUMBER} is reserved for Administration.`,
    });
    return;
  }

  if (!isValidStudentMatricNumber(normalizedMatric)) {
    res.status(400).json({
      error: 'Matriculation number must be 12 digits beginning with 260403010 (e.g. 260403010002).',
    });
    return;
  }

  const cleanOtherNames = typeof otherNames === 'string' && otherNames.trim() ? otherNames.trim() : null;
  const cleanDept = typeof department === 'string' && department.trim()
    ? department.trim()
    : 'Civil & Construction Engineering';
  const parsedLevel = Number(level || 100);
  const cleanPayment = paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';

  if (![100, 200, 300, 400, 500].includes(parsedLevel)) {
    res.status(400).json({ error: 'Level must be 100, 200, 300, 400, or 500.' });
    return;
  }

  try {
    const { data, error } = await supabase
      .from('students')
      .insert({
        first_name: firstName.trim(),
        surname: surname.trim(),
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
        res.status(409).json({ error: `A student with matric number ${normalizedMatric} already exists.` });
        return;
      }
      res.status(400).json({ error: error.message || 'Could not create student record.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'STUDENT_ADDED',
      target_type: 'student',
      target_id: data.id,
      details: { matric_number: normalizedMatric, payment_status: cleanPayment },
      ip_address: req.ip || null,
    });

    res.status(201).json({ student: data });
  } catch {
    res.status(500).json({ error: 'Unable to save student record.' });
  }
});

// CSV bulk import
router.post('/students/import-csv', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const { rows, confirmVerifiedPayments } = req.body || {};
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Provide at least one student row to import.' });
    return;
  }

  if (rows.length > 500) {
    res.status(400).json({ error: 'Maximum 500 student rows per import batch.' });
    return;
  }

  const { data: existingRows } = await supabase.from('students').select('matric_number');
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
    const firstName = String(row?.first_name || '').trim();
    const surname = String(row?.surname || '').trim();
    const otherNames = String(row?.other_names || '').trim() || null;
    const matric = normalizeMatricNumber(String(row?.matric_number || ''));
    const dept = String(row?.department || 'Civil & Construction Engineering').trim();
    const levelNum = Number(row?.level || 100);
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
      department: dept || 'Civil & Construction Engineering',
      level: [100, 200, 300, 400, 500].includes(levelNum) ? levelNum : 100,
      payment_status: safePaymentStatus,
      activation_status: 'NOT_ACTIVATED',
    });
  }

  if (toInsert.length === 0) {
    res.status(400).json({
      error: 'No valid new student records found to import.',
      importedCount: 0,
      skipped,
    });
    return;
  }

  try {
    const { data, error } = await supabase.from('students').insert(toInsert).select('id');
    if (error) {
      res.status(400).json({ error: error.message || 'Bulk import failed.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'STUDENTS_CSV_IMPORTED',
      target_type: 'student_batch',
      target_id: null,
      details: { importedCount: data?.length || 0, skippedCount: skipped.length },
      ip_address: req.ip || null,
    });

    res.status(201).json({
      importedCount: data?.length || 0,
      skipped,
    });
  } catch {
    res.status(500).json({ error: 'Unexpected error importing CSV records.' });
  }
});

// Edit student or suspend/reactivate
router.patch('/students/:id', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const studentId = req.params.id;
  const { firstName, surname, otherNames, department, level, activationStatus } = req.body || {};

  try {
    const { data: existing, error: findErr } = await supabase
      .from('students')
      .select('*')
      .eq('id', studentId)
      .maybeSingle();

    if (findErr || !existing) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof firstName === 'string' && firstName.trim()) updates.first_name = firstName.trim();
    if (typeof surname === 'string' && surname.trim()) updates.surname = surname.trim();
    if (otherNames !== undefined) {
      updates.other_names = typeof otherNames === 'string' && otherNames.trim() ? otherNames.trim() : null;
    }
    if (typeof department === 'string' && department.trim()) updates.department = department.trim();
    if (level !== undefined && [100, 200, 300, 400, 500].includes(Number(level))) {
      updates.level = Number(level);
    }

    if (activationStatus === 'SUSPENDED' || activationStatus === 'ACTIVATED') {
      if (activationStatus === 'ACTIVATED' && !existing.user_id) {
        res.status(400).json({ error: 'Cannot mark an unactivated student as activated.' });
        return;
      }
      updates.activation_status = activationStatus;
      if (existing.user_id) {
        await supabase
          .from('profiles')
          .update({ is_active: activationStatus === 'ACTIVATED', updated_at: new Date().toISOString() })
          .eq('id', existing.user_id);
      }
    }

    const { data, error } = await supabase
      .from('students')
      .update(updates)
      .eq('id', studentId)
      .select('*')
      .single();

    if (error) {
      res.status(400).json({ error: 'Failed to update student record.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: activationStatus === 'SUSPENDED' ? 'STUDENT_SUSPENDED' : 'STUDENT_UPDATED',
      target_type: 'student',
      target_id: studentId,
      details: updates,
      ip_address: req.ip || null,
    });

    res.json({ student: data });
  } catch {
    res.status(500).json({ error: 'Unable to update student record.' });
  }
});

// Record and approve/reject manual class dues payment
router.post('/students/:id/payments', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const studentId = req.params.id;
  const { amountNgn, paymentDate, receiptReference, status, notes } = req.body || {};
  const parsedAmount = Number(amountNgn);
  const paymentDecision = status === 'REJECTED' ? 'REJECTED' : 'APPROVED';

  if (!Number.isInteger(parsedAmount) || parsedAmount < 0) {
    res.status(400).json({ error: 'Payment amount must be a valid whole Naira number.' });
    return;
  }

  if (typeof paymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    res.status(400).json({ error: 'Payment date must be in YYYY-MM-DD format.' });
    return;
  }

  if (typeof receiptReference !== 'string' || !receiptReference.trim()) {
    res.status(400).json({ error: 'Receipt reference is required.' });
    return;
  }

  try {
    const { data: student, error: findError } = await supabase
      .from('students')
      .select('id, matric_number')
      .eq('id', studentId)
      .maybeSingle();

    if (findError || !student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    const { data: paymentRecord, error: payErr } = await supabase
      .from('payments')
      .insert({
        student_id: studentId,
        amount_ngn: parsedAmount,
        payment_date: paymentDate,
        receipt_reference: receiptReference.trim(),
        status: paymentDecision,
        notes: typeof notes === 'string' ? notes.trim() : null,
        recorded_by: req.authUser.id,
      })
      .select('*')
      .single();

    if (payErr) {
      res.status(400).json({ error: payErr.message || 'Unable to record payment.' });
      return;
    }

    const nextStudentPaymentStatus = paymentDecision === 'APPROVED' ? 'PAID' : 'REJECTED';
    await supabase
      .from('students')
      .update({
        payment_status: nextStudentPaymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId);

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: paymentDecision === 'APPROVED' ? 'PAYMENT_APPROVED' : 'PAYMENT_REJECTED',
      target_type: 'payment',
      target_id: paymentRecord.id,
      details: {
        student_id: studentId,
        matric_number: student.matric_number,
        amount_ngn: parsedAmount,
        receipt_reference: receiptReference.trim(),
      },
      ip_address: req.ip || null,
    });

    res.status(201).json({ payment: paymentRecord, paymentStatus: nextStudentPaymentStatus });
  } catch {
    res.status(500).json({ error: 'Unexpected error recording payment.' });
  }
});

router.get('/payments', async (_req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  try {
    const { data, error } = await supabase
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

    if (error) {
      res.status(500).json({ error: 'Unable to load payment history.' });
      return;
    }

    res.json({ payments: data || [] });
  } catch {
    res.status(500).json({ error: 'Unexpected error loading payments.' });
  }
});

/**
 * Generates an easy-to-read single-use CCE-XXXX-XXX activation code for ONE paid,
 * unactivated 100-level Civil & Construction Engineering student.
 * Returns the plaintext code ONCE so the admin can share it privately.
 */
router.post('/students/:id/activation-code', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const studentId = req.params.id;

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, department, level, payment_status, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr || !student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    if (student.payment_status !== 'PAID') {
      res.status(400).json({
        error: 'Class dues must be approved as PAID before generating an activation code.',
      });
      return;
    }

    if (!isCivilEngineeringDepartment(student.department) || student.level !== 100) {
      res.status(400).json({
        error: 'Activation codes can only be issued for 100-level Civil & Construction Engineering students.',
      });
      return;
    }

    if (student.activation_status === 'ACTIVATED') {
      res.status(400).json({
        error: 'This student account is already activated. Generate a password recovery code instead if needed.',
      });
      return;
    }

    // Check if an unused, non-revoked activation code already exists
    const { data: existingActive } = await supabase
      .from('activation_codes')
      .select('id, expires_at')
      .eq('student_id', studentId)
      .eq('code_type', 'ACTIVATION')
      .is('used_at', null)
      .is('revoked_at', null)
      .maybeSingle();

    if (existingActive) {
      // If expired, auto-revoke it cleanly; if still valid, ask admin to use Revoke & Replace
      if (new Date(existingActive.expires_at).getTime() <= Date.now()) {
        await supabase
          .from('activation_codes')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', existingActive.id);
      } else {
        res.status(409).json({
          error: 'An unused activation code already exists for this student. Use Revoke & Replace to issue a new code.',
        });
        return;
      }
    }

    const generated = await insertUniqueActivationCode(studentId, 'ACTIVATION', req.authUser.id);

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'ACTIVATION_CODE_GENERATED',
      target_type: 'student',
      target_id: studentId,
      details: {
        matric_number: student.matric_number,
        expires_at: generated.codeRecord.expires_at,
      },
      ip_address: req.ip || null,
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
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to generate activation code.',
    });
  }
});

/**
 * Revokes any unused activation code for a student, and optionally generates a replacement.
 */
router.post('/students/:id/activation-code/revoke', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const studentId = req.params.id;
  const replace = req.body?.replace === true;

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, department, level, payment_status, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr || !student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const { data: revokedRows, error: revokeErr } = await supabase
      .from('activation_codes')
      .update({ revoked_at: nowIso })
      .eq('student_id', studentId)
      .eq('code_type', 'ACTIVATION')
      .is('used_at', null)
      .is('revoked_at', null)
      .select('id');

    if (revokeErr) {
      res.status(500).json({ error: 'Unable to revoke existing activation code.' });
      return;
    }

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'ACTIVATION_CODE_REVOKED',
      target_type: 'student',
      target_id: studentId,
      details: {
        matric_number: student.matric_number,
        revokedCount: revokedRows?.length || 0,
        replaced: replace,
      },
      ip_address: req.ip || null,
    });

    if (!replace) {
      res.json({
        revokedCount: revokedRows?.length || 0,
        plaintextCode: null,
      });
      return;
    }

    if (student.payment_status !== 'PAID') {
      res.status(400).json({
        error: 'Previous code revoked, but replacement requires approved PAID class dues.',
      });
      return;
    }

    if (student.activation_status === 'ACTIVATED') {
      res.status(400).json({
        error: 'Cannot issue activation replacement because account is already activated.',
      });
      return;
    }

    const generated = await insertUniqueActivationCode(studentId, 'ACTIVATION', req.authUser.id);

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'ACTIVATION_CODE_REPLACED',
      target_type: 'student',
      target_id: studentId,
      details: {
        matric_number: student.matric_number,
        expires_at: generated.codeRecord.expires_at,
      },
      ip_address: req.ip || null,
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
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to revoke and replace activation code.',
    });
  }
});

/**
 * Generates a single-use CCE-XXXX-XXX password recovery code for an activated student.
 */
router.post('/students/:id/recovery-code', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  const studentId = req.params.id;
  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, activation_status')
      .eq('id', studentId)
      .maybeSingle();

    if (studentErr || !student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    if (student.activation_status !== 'ACTIVATED') {
      res.status(400).json({ error: 'Recovery codes are only for already-activated student accounts.' });
      return;
    }

    // Revoke any older unused recovery code first
    await supabase
      .from('activation_codes')
      .update({ revoked_at: new Date().toISOString() })
      .eq('student_id', studentId)
      .eq('code_type', 'RECOVERY')
      .is('used_at', null)
      .is('revoked_at', null);

    const generated = await insertUniqueActivationCode(studentId, 'RECOVERY', req.authUser.id);

    await supabase.from('audit_logs').insert({
      actor_id: req.authUser.id,
      action: 'RECOVERY_CODE_GENERATED',
      target_type: 'student',
      target_id: studentId,
      details: { matric_number: student.matric_number },
      ip_address: req.ip || null,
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
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to generate recovery code.',
    });
  }
});

export default router;
