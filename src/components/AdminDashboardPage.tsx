import {
  Activity,
  Ban,
  BookOpen,
  Calendar,
  Check,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Pencil,
  RefreshCw,
  Settings,
  ShieldCheck,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type {
  AdminOverview,
  AuditLogRecord,
  GeneratedCodePayload,
  PaymentHistoryRecord,
  PortalRoute,
  StudentRecord,
} from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import { AdminAnnouncementsPanel } from './AdminAnnouncementsPanel.tsx';
import { AdminCoursesMaterialsPanel } from './AdminCoursesMaterialsPanel.tsx';
import { AdminMediaCenterPanel } from './AdminMediaCenterPanel.tsx';
import { AdminTimetablesPanel } from './AdminTimetablesPanel.tsx';
import { isSafeHttpUrl, uploadPortalMediaFile } from './MediaPreview.tsx';

interface AdminDashboardPageProps {
  onNavigate: (route: PortalRoute) => void;
}

type AdminSection =
  | 'overview'
  | 'students'
  | 'payments'
  | 'announcements'
  | 'timetables'
  | 'courses'
  | 'media-center'
  | 'settings'
  | 'roadmap';

interface CsvPreviewRow {
  first_name: string;
  surname: string;
  other_names: string;
  matric_number: string;
  department: string;
  level: number;
  payment_status: string;
  error?: string;
}

const MATRIC_PATTERN = /^260403010\d{3}$/;
const RESERVED_ADMIN_MATRIC = '260403010001';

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

function canonicalizeClientDepartment(raw: string): string {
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

function isClientCivilEngineeringDepartment(department: string): boolean {
  const canonical = canonicalizeClientDepartment(department);
  const clean = canonical.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  return clean === 'civil and construction engineering' || clean === 'cce';
}

function parseClientLevel(raw: string): number {
  const match = raw.match(/\b(100|200|300|400|500)\b/);
  return match ? Number(match[1]) : 100;
}

function detectCsvDelimiter(line: string): string {
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestCount = 0;

  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        count += 1;
      }
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function splitCsvLine(line: string, delimiter = ','): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

const CSV_HEADER_ALIASES: Record<string, keyof Omit<CsvPreviewRow, 'error'>> = {
  first_name: 'first_name',
  firstname: 'first_name',
  given_name: 'first_name',
  givenname: 'first_name',
  forename: 'first_name',
  first: 'first_name',
  surname: 'surname',
  last_name: 'surname',
  lastname: 'surname',
  family_name: 'surname',
  familyname: 'surname',
  last: 'surname',
  other_names: 'other_names',
  other_name: 'other_names',
  othernames: 'other_names',
  othername: 'other_names',
  middle_name: 'other_names',
  middlename: 'other_names',
  middle: 'other_names',
  matric_number: 'matric_number',
  matric_no: 'matric_number',
  matricno: 'matric_number',
  matriculation_number: 'matric_number',
  matriculation_no: 'matric_number',
  matric: 'matric_number',
  department: 'department',
  dept: 'department',
  programme: 'department',
  program: 'department',
  course: 'department',
  level: 'level',
  lvl: 'level',
  payment_status: 'payment_status',
  payment: 'payment_status',
  dues_status: 'payment_status',
  dues: 'payment_status',
  status: 'payment_status',
  paid: 'payment_status',
};

function normalizeCsvHeaderKey(rawHeader: string): string {
  const key = rawHeader
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return CSV_HEADER_ALIASES[key] || key;
}

function validatePreviewRow(
  row: Omit<CsvPreviewRow, 'error'>,
  seenMatrics: Set<string>,
): string | undefined {
  if (!row.first_name || !row.surname || !row.matric_number) {
    return 'Missing name or matric number';
  }
  if (row.matric_number === RESERVED_ADMIN_MATRIC) {
    return 'Reserved admin matric number';
  }
  if (!MATRIC_PATTERN.test(row.matric_number)) {
    return 'Must be 12 digits starting with 260403010';
  }
  if (!isClientCivilEngineeringDepartment(row.department)) {
    return `Ineligible dept (${row.department})`;
  }
  if (row.level !== 100) {
    return `Ineligible level (${row.level} — must be 100)`;
  }
  if (seenMatrics.has(row.matric_number)) {
    return 'Duplicate matric in CSV';
  }
  return undefined;
}

function formatAuditMetadata(log: AuditLogRecord): {
  summary: string;
  outcome: string;
  metadataItems: { label: string; value: string }[];
} {
  const details = log.details || {};
  const outcome = typeof details.outcome === 'string' ? details.outcome : 'INFO';
  const summary =
    typeof details.summary === 'string' && details.summary.trim()
      ? details.summary
      : `${log.action} on ${log.target_type}`;

  const ignoredKeys = new Set(['summary', 'outcome', 'recordedAt', 'userAgent']);
  const metadataItems: { label: string; value: string }[] = [];

  for (const [key, val] of Object.entries(details)) {
    if (ignoredKeys.has(key) || val === null || val === undefined || val === '') continue;
    const formattedValue =
      typeof val === 'object' ? JSON.stringify(val) : String(val);
    metadataItems.push({ label: key, value: formattedValue });
  }

  return { summary, outcome, metadataItems };
}

function parseCsvText(raw: string): CsvPreviewRow[] {
  const cleanRaw = raw.replace(/^\uFEFF/, '');
  const lines = cleanRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const delimiter = detectCsvDelimiter(lines[0]);
  const firstParts = splitCsvLine(lines[0], delimiter).map(normalizeCsvHeaderKey);
  const hasHeader =
    firstParts.includes('first_name') ||
    firstParts.includes('matric_number') ||
    firstParts.includes('surname');

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const seenMatrics = new Set<string>();

  const defaultMapForRow = (cols: string[]) => {
    if (cols.length === 3) {
      return ['first_name', 'surname', 'matric_number'];
    }
    if (cols.length === 4 && /^260403010\d{3}$/.test((cols[2] || '').replace(/[\u2010-\u2015\u2212\s-]+/g, ''))) {
      return ['first_name', 'surname', 'matric_number', 'payment_status'];
    }
    return ['first_name', 'surname', 'other_names', 'matric_number', 'department', 'level', 'payment_status'];
  };

  return dataLines.map((line) => {
    const cols = splitCsvLine(line, delimiter);
    const activeMap = hasHeader ? firstParts : defaultMapForRow(cols);

    const colVal = (key: string) => {
      const idx = activeMap.indexOf(key);
      return idx !== -1 ? (cols[idx] || '').trim() : '';
    };

    const first_name = colVal('first_name').replace(/\s+/g, ' ');
    const surname = colVal('surname').replace(/\s+/g, ' ');
    const other_names = colVal('other_names').replace(/\s+/g, ' ');
    const matric_number = colVal('matric_number').replace(/[\u2010-\u2015\u2212\s-]+/g, '');
    const department = canonicalizeClientDepartment(colVal('department'));
    const level = parseClientLevel(colVal('level'));
    const rawPay = colVal('payment_status').toUpperCase();
    const payment_status = ['PAID', 'APPROVED', 'YES', 'TRUE', '1'].includes(rawPay)
      ? 'PAID'
      : 'UNPAID';

    const baseRow: Omit<CsvPreviewRow, 'error'> = {
      first_name,
      surname,
      other_names,
      matric_number,
      department,
      level,
      payment_status,
    };

    const error = validatePreviewRow(baseRow, seenMatrics);
    if (matric_number) {
      seenMatrics.add(matric_number);
    }

    return {
      ...baseRow,
      error,
    };
  });
}

export function AdminDashboardPage({ onNavigate }: AdminDashboardPageProps) {
  const { user, authFetch, signOut } = useAuth();
  const { showToast } = useToast();

  const [section, setSection] = useState<AdminSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [payments, setPayments] = useState<PaymentHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Settings form
  const [duesAmount, setDuesAmount] = useState('500');
  const [supportEmail, setSupportEmail] = useState('');
  const [supportOffice, setSupportOffice] = useState('');
  const settingsSeededRef = useRef(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // Student filters & add form
  const [searchQuery, setSearchQuery] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<
    'ALL' | 'READY_TO_VERIFY' | 'NEEDS_CODE' | 'UNPAID' | 'PAID' | 'INELIGIBLE'
  >('ALL');
  const [newFirstName, setNewFirstName] = useState('');
  const [newSurname, setNewSurname] = useState('');
  const [newOtherNames, setNewOtherNames] = useState('');
  const [newMatric, setNewMatric] = useState('');
  const [newPaymentStatus, setNewPaymentStatus] = useState<'UNPAID' | 'PAID'>('UNPAID');
  const [addingStudent, setAddingStudent] = useState(false);

  // CSV preview state
  const [csvRows, setCsvRows] = useState<CsvPreviewRow[]>([]);
  const [confirmVerifiedCsvPayments, setConfirmVerifiedCsvPayments] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvImportResult, setCsvImportResult] = useState<{
    importedCount: number;
    skipped: { matricNumber: string; reason: string }[];
  } | null>(null);

  // Student record edit drawer/panel state (fix swapped names or dept/level on existing records)
  const [editingStudent, setEditingStudent] = useState<StudentRecord | null>(null);
  const [editFirstName, setEditFirstName] = useState('');
  const [editSurname, setEditSurname] = useState('');
  const [editOtherNames, setEditOtherNames] = useState('');
  const [editDepartment, setEditDepartment] = useState('Civil & Construction Engineering');
  const [editLevel, setEditLevel] = useState('100');
  const [savingEdit, setSavingEdit] = useState(false);

  // Payment approval modal/panel state
  const [selectedPaymentStudent, setSelectedPaymentStudent] = useState<StudentRecord | null>(null);
  const [payAmount, setPayAmount] = useState('500');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payReceipt, setPayReceipt] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [previewReceiptPayment, setPreviewReceiptPayment] = useState<PaymentHistoryRecord | null>(null);

  useEffect(() => {
    if (!receiptFile || !receiptFile.type.startsWith('image/')) {
      setReceiptPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(receiptFile);
    setReceiptPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [receiptFile]);

  // One-time activation / recovery code reveal banner (displayed once only!)
  const [revealedCode, setRevealedCode] = useState<GeneratedCodePayload | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [busyStudentId, setBusyStudentId] = useState<string | null>(null);
  const [confirmRevokeAllCodes, setConfirmRevokeAllCodes] = useState(false);
  const [revokingAllCodes, setRevokingAllCodes] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, studentsRes, paymentsRes] = await Promise.all([
        authFetch('/api/admin/overview'),
        authFetch('/api/admin/students'),
        authFetch('/api/admin/payments'),
      ]);

      const [parsedOverview, parsedStudents, parsedPayments] = await Promise.all([
        readApiResponse<AdminOverview>(overviewRes),
        readApiResponse<{ students?: StudentRecord[] }>(studentsRes),
        readApiResponse<{ payments?: PaymentHistoryRecord[] }>(paymentsRes),
      ]);

      if (!parsedOverview.ok || !parsedOverview.data) {
        setError(parsedOverview.error || 'Unable to load administrator dashboard.');
        return;
      }

      setOverview(parsedOverview.data);
      if (parsedOverview.data.settings && !settingsSeededRef.current) {
        settingsSeededRef.current = true;
        const defaultAmt = String(parsedOverview.data.settings.class_dues_amount_ngn ?? 500);
        setDuesAmount(defaultAmt);
        setPayAmount(defaultAmt);
        setSupportEmail(parsedOverview.data.settings.support_email || '');
        setSupportOffice(parsedOverview.data.settings.support_office || '');
      }

      if (parsedStudents.ok && parsedStudents.data) {
        setStudents(parsedStudents.data.students || []);
      } else if (!parsedStudents.ok) {
        showToast('Could not load full student list', 'error', parsedStudents.error || undefined);
      }

      if (parsedPayments.ok && parsedPayments.data) {
        setPayments(parsedPayments.data.payments || []);
      } else if (!parsedPayments.ok) {
        showToast('Could not load payment history', 'error', parsedPayments.error || undefined);
      }
    } catch (err) {
      logClientError('admin-dashboard', 'LOAD_ALL_NETWORK_ERROR', err, {
        adminId: user?.id || null,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error loading dashboard data (${detail}).`);
    } finally {
      setLoading(false);
    }
  }, [authFetch, showToast, user?.id]);

  useEffect(() => {
    if (!user || user.role !== 'admin') {
      onNavigate('admin-login');
      return;
    }
    loadAll();
  }, [user, loadAll, onNavigate]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students.filter((s) => {
      if (paymentFilter === 'PAID' && s.payment_status !== 'PAID') return false;
      if (paymentFilter === 'UNPAID' && s.payment_status !== 'UNPAID') return false;
      if (paymentFilter === 'READY_TO_VERIFY' && s.readinessStatus !== 'READY_TO_VERIFY') return false;
      if (paymentFilter === 'NEEDS_CODE' && s.readinessStatus !== 'NEEDS_CODE') return false;
      if (paymentFilter === 'INELIGIBLE' && s.readinessStatus !== 'INELIGIBLE') return false;
      if (!q) return true;
      return (
        s.first_name.toLowerCase().includes(q) ||
        s.surname.toLowerCase().includes(q) ||
        s.matric_number.toLowerCase().includes(q)
      );
    });
  }, [students, searchQuery, paymentFilter]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const response = await authFetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          classDuesAmountNgn: Number(duesAmount),
          supportEmail,
          supportOffice,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not save settings', 'error', parsed.error || undefined);
        return;
      }
      showToast('Portal settings updated', 'success');
      await loadAll();
    } catch (err) {
      logClientError('admin-settings', 'SAVE_SETTINGS_NETWORK_ERROR', err, {
        endpoint: '/api/admin/settings',
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error saving settings', 'error', detail);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddStudent = async (e: FormEvent) => {
    e.preventDefault();
    setAddingStudent(true);
    try {
      const response = await authFetch('/api/admin/students', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: newFirstName,
          surname: newSurname,
          otherNames: newOtherNames,
          matricNumber: newMatric,
          department: 'Civil & Construction Engineering',
          level: 100,
          paymentStatus: newPaymentStatus,
        }),
      });
      const parsed = await readApiResponse<{ student?: StudentRecord }>(response);
      if (!parsed.ok || !parsed.data?.student) {
        showToast('Could not add student', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        'Student added',
        'success',
        `${parsed.data.student.matric_number} is now in the registry.`,
      );
      setNewFirstName('');
      setNewSurname('');
      setNewOtherNames('');
      setNewMatric('');
      setNewPaymentStatus('UNPAID');
      await loadAll();
    } catch (err) {
      logClientError('admin-students', 'ADD_STUDENT_NETWORK_ERROR', err, {
        endpoint: '/api/admin/students',
        matricNumber: newMatric,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error adding student', 'error', detail);
    } finally {
      setAddingStudent(false);
    }
  };

  const handleDownloadCsvTemplate = () => {
    const csv = [
      'first_name,surname,other_names,matric_number,department,level,payment_status',
      'John,Doe,Michael,260403010002,Civil & Construction Engineering,100,UNPAID',
      'Amina,Bello,,260403010003,Civil & Construction Engineering,100,UNPAID',
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lasustech_cce_100l_students_template.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const handleCsvFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvImportResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const rows = parseCsvText(text);
      if (rows.length === 0) {
        showToast('CSV file is empty', 'error', 'Upload a CSV with at least one student row.');
      }
      setCsvRows(rows);
    };
    reader.onerror = () => {
      logClientError('admin-csv', 'FILE_READ_FAILED', reader.error || new Error('FileReader error'), {
        fileName: file.name,
        fileSize: file.size,
      });
      showToast('Could not read CSV file', 'error', 'Ensure the file is a valid UTF-8 .csv file.');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSwapCsvNames = () => {
    setCsvRows((prev) => {
      const seen = new Set<string>();
      return prev.map((row) => {
        const swapped: Omit<CsvPreviewRow, 'error'> = {
          ...row,
          first_name: row.surname,
          surname: row.first_name,
        };
        const error = validatePreviewRow(swapped, seen);
        if (swapped.matric_number) seen.add(swapped.matric_number);
        return { ...swapped, error };
      });
    });
    showToast('Swapped First Name & Surname in CSV preview', 'info');
  };

  const handleConfirmCsvImport = async () => {
    const validRows = csvRows.filter((r) => !r.error);
    if (validRows.length === 0) {
      showToast('No valid rows to import', 'error');
      return;
    }
    setImportingCsv(true);
    setCsvImportResult(null);
    try {
      const response = await authFetch('/api/admin/students/import-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: validRows,
          confirmVerifiedPayments: confirmVerifiedCsvPayments,
        }),
      });
      const parsed = await readApiResponse<{
        importedCount?: number;
        skipped?: { matricNumber: string; reason: string }[];
      }>(response);
      if (!parsed.ok || !parsed.data) {
        showToast('Import failed', 'error', parsed.error || undefined);
        return;
      }
      const importedCount = parsed.data.importedCount ?? 0;
      const skipped = parsed.data.skipped || [];
      setCsvImportResult({ importedCount, skipped });
      showToast(
        'CSV import complete',
        'success',
        `Imported ${importedCount} student(s). Skipped ${skipped.length}.`,
      );
      setCsvRows([]);
      setConfirmVerifiedCsvPayments(false);
      await loadAll();
    } catch (err) {
      logClientError('admin-csv', 'IMPORT_CSV_NETWORK_ERROR', err, {
        endpoint: '/api/admin/students/import-csv',
        rowCount: validRows.length,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error during CSV import', 'error', detail);
    } finally {
      setImportingCsv(false);
    }
  };

  const handleStartEditStudent = (student: StudentRecord) => {
    setEditingStudent(student);
    setEditFirstName(student.first_name);
    setEditSurname(student.surname);
    setEditOtherNames(student.other_names || '');
    setEditDepartment(student.department || 'Civil & Construction Engineering');
    setEditLevel(String(student.level || 100));
  };

  const handleSaveEditStudent = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    setSavingEdit(true);
    try {
      const response = await authFetch(`/api/admin/students/${editingStudent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: editFirstName,
          surname: editSurname,
          otherNames: editOtherNames,
          department: editDepartment,
          level: Number(editLevel),
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not update student', 'error', parsed.error || undefined);
        return;
      }
      showToast('Student record updated', 'success', `${editingStudent.matric_number} saved.`);
      setEditingStudent(null);
      await loadAll();
    } catch (err) {
      logClientError('admin-students', 'EDIT_STUDENT_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${editingStudent.id}`,
        studentId: editingStudent.id,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error updating student', 'error', detail);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleSuspend = async (student: StudentRecord) => {
    if (student.activation_status === 'NOT_ACTIVATED') return;
    const nextStatus = student.activation_status === 'SUSPENDED' ? 'ACTIVATED' : 'SUSPENDED';
    setBusyStudentId(student.id);
    try {
      const response = await authFetch(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activationStatus: nextStatus }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Update failed', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        nextStatus === 'SUSPENDED' ? 'Account suspended' : 'Account reactivated',
        'info',
      );
      await loadAll();
    } catch (err) {
      logClientError('admin-students', 'TOGGLE_SUSPEND_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${student.id}`,
        studentId: student.id,
        nextStatus,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error updating account status', 'error', detail);
    } finally {
      setBusyStudentId(null);
    }
  };

  const handleQuickPaymentStatus = async (
    student: StudentRecord,
    nextStatus: 'PAID' | 'UNPAID',
  ) => {
    setBusyStudentId(student.id);
    try {
      const response = await authFetch(`/api/admin/students/${student.id}/payment-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentStatus: nextStatus }),
      });
      const parsed = await readApiResponse<{ paymentStatus?: string }>(response);
      if (!parsed.ok) {
        showToast('Could not update payment status', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        nextStatus === 'PAID' ? 'Payment marked PAID' : 'Payment marked UNPAID',
        nextStatus === 'PAID' ? 'success' : 'info',
        `${student.first_name} ${student.surname} (${student.matric_number})`,
      );
      if (selectedPaymentStudent?.id === student.id) {
        setSelectedPaymentStudent((prev) => (prev ? { ...prev, payment_status: nextStatus } : null));
      }
      await loadAll();
    } catch (err) {
      logClientError('admin-payments', 'QUICK_PAYMENT_STATUS_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${student.id}/payment-status`,
        studentId: student.id,
        nextStatus,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error updating payment status', 'error', detail);
    } finally {
      setBusyStudentId(null);
    }
  };

  const handleReceiptFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/') && file.type !== 'application/pdf') {
      showToast('Unsupported receipt format', 'error', 'Upload a JPG, PNG, WebP, GIF image or PDF.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast('Receipt file too large', 'error', 'Maximum file size is 20 MB.');
      return;
    }
    setReceiptFile(file);
  };

  const handleRecordPayment = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!selectedPaymentStudent) return;
    setSubmittingPayment(true);
    try {
      let uploadedReceipt: {
        bucket: string;
        path: string;
        mimeType: string;
        fileName: string;
      } | null = null;

      if (receiptFile) {
        setUploadingReceipt(true);
        try {
          const uploaded = await uploadPortalMediaFile(authFetch, receiptFile, 'payment-receipts');
          uploadedReceipt = {
            bucket: uploaded.bucket,
            path: uploaded.path,
            mimeType: uploaded.mimeType,
            fileName: uploaded.fileName,
          };
        } finally {
          setUploadingReceipt(false);
        }
      }

      const response = await authFetch(`/api/admin/students/${selectedPaymentStudent.id}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountNgn: Number(payAmount),
          paymentDate: payDate,
          receiptReference: payReceipt,
          transactionId: payReceipt,
          status: decision,
          notes: payNotes,
          receiptBucket: uploadedReceipt?.bucket || null,
          receiptPath: uploadedReceipt?.path || null,
          receiptMimeType: uploadedReceipt?.mimeType || null,
          receiptFileName: uploadedReceipt?.fileName || null,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not record payment', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        decision === 'APPROVED' ? 'Class dues approved (PAID)' : 'Payment marked rejected',
        decision === 'APPROVED' ? 'success' : 'info',
      );
      setSelectedPaymentStudent(null);
      setPayReceipt('');
      setPayNotes('');
      setReceiptFile(null);
      await loadAll();
    } catch (err) {
      logClientError('admin-payments', 'RECORD_PAYMENT_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${selectedPaymentStudent.id}/payments`,
        studentId: selectedPaymentStudent.id,
        decision,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Error recording payment', 'error', detail);
    } finally {
      setUploadingReceipt(false);
      setSubmittingPayment(false);
    }
  };

  const handleGenerateActivationCode = async (studentId: string) => {
    setBusyStudentId(studentId);
    setCopiedCode(false);
    try {
      const response = await authFetch(`/api/admin/students/${studentId}/activation-code`, {
        method: 'POST',
      });
      const parsed = await readApiResponse<{
        plaintextCode: string;
        expiresAt: string;
        student: GeneratedCodePayload['student'];
      }>(response);
      if (!parsed.ok || !parsed.data) {
        showToast('Cannot generate code', 'error', parsed.error || undefined);
        return;
      }
      setRevealedCode({
        plaintextCode: parsed.data.plaintextCode,
        expiresAt: parsed.data.expiresAt,
        kind: 'ACTIVATION',
        student: parsed.data.student,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('Activation code generated', 'success', 'Copy and share it privately with the student.');
      await loadAll();
    } catch (err) {
      logClientError('admin-codes', 'GENERATE_ACTIVATION_CODE_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${studentId}/activation-code`,
        studentId,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error generating activation code', 'error', detail);
    } finally {
      setBusyStudentId(null);
    }
  };

  const handleRevokeActivationCode = async (studentId: string, replace: boolean) => {
    setBusyStudentId(studentId);
    setCopiedCode(false);
    try {
      const response = await authFetch(`/api/admin/students/${studentId}/activation-code/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replace }),
      });
      const parsed = await readApiResponse<{
        plaintextCode?: string;
        expiresAt?: string;
        student?: GeneratedCodePayload['student'];
      }>(response);
      if (!parsed.ok) {
        showToast('Action failed', 'error', parsed.error || undefined);
        return;
      }
      if (replace && parsed.data?.plaintextCode && parsed.data.expiresAt && parsed.data.student) {
        setRevealedCode({
          plaintextCode: parsed.data.plaintextCode,
          expiresAt: parsed.data.expiresAt,
          kind: 'ACTIVATION',
          student: parsed.data.student,
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
        showToast('Replacement activation code generated', 'success');
      } else {
        showToast('Unused activation code revoked', 'info');
      }
      await loadAll();
    } catch (err) {
      logClientError('admin-codes', 'REVOKE_ACTIVATION_CODE_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${studentId}/activation-code/revoke`,
        studentId,
        replace,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error updating activation code', 'error', detail);
    } finally {
      setBusyStudentId(null);
    }
  };

  const handleGenerateRecoveryCode = async (studentId: string) => {
    setBusyStudentId(studentId);
    setCopiedCode(false);
    try {
      const response = await authFetch(`/api/admin/students/${studentId}/recovery-code`, {
        method: 'POST',
      });
      const parsed = await readApiResponse<{
        plaintextCode: string;
        expiresAt: string;
        student: GeneratedCodePayload['student'];
      }>(response);
      if (!parsed.ok || !parsed.data) {
        showToast('Cannot generate recovery code', 'error', parsed.error || undefined);
        return;
      }
      setRevealedCode({
        plaintextCode: parsed.data.plaintextCode,
        expiresAt: parsed.data.expiresAt,
        kind: 'RECOVERY',
        student: parsed.data.student,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('Password recovery code generated', 'success');
    } catch (err) {
      logClientError('admin-codes', 'GENERATE_RECOVERY_CODE_NETWORK_ERROR', err, {
        endpoint: `/api/admin/students/${studentId}/recovery-code`,
        studentId,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error generating recovery code', 'error', detail);
    } finally {
      setBusyStudentId(null);
    }
  };

  const handleRevokeAllUnusedCodes = async () => {
    setRevokingAllCodes(true);
    try {
      const response = await authFetch('/api/admin/codes/revoke-all-unused', {
        method: 'POST',
      });
      const parsed = await readApiResponse<{
        revokedCount?: number;
        activationCount?: number;
        recoveryCount?: number;
      }>(response);
      if (!parsed.ok || !parsed.data) {
        showToast('Could not revoke unused codes', 'error', parsed.error || undefined);
        return;
      }
      const { revokedCount = 0, activationCount = 0, recoveryCount = 0 } = parsed.data;
      setConfirmRevokeAllCodes(false);
      showToast(
        `Revoked ${revokedCount} unused code(s)`,
        'info',
        `${activationCount} activation and ${recoveryCount} recovery code(s) deactivated. Used code history kept.`,
      );
      await loadAll();
    } catch (err) {
      logClientError('admin-codes', 'REVOKE_ALL_UNUSED_NETWORK_ERROR', err, {
        endpoint: '/api/admin/codes/revoke-all-unused',
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      showToast('Network error revoking unused codes', 'error', detail);
    } finally {
      setRevokingAllCodes(false);
    }
  };

  const handleCopyCode = async () => {
    if (!revealedCode) return;
    try {
      await navigator.clipboard.writeText(revealedCode.plaintextCode);
      setCopiedCode(true);
      showToast(`${revealedCode.kind === 'RECOVERY' ? 'Recovery' : 'Activation'} code copied`, 'success');
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch (err) {
      logClientError('admin-codes', 'COPY_CODE_CLIPBOARD_FAILED', err);
      showToast('Copy failed', 'error', 'Copy the code manually from the box.');
    }
  };

  const handleLogout = async () => {
    await signOut();
    showToast('Signed out', 'info');
    onNavigate('home');
  };

  if (!user || user.role !== 'admin') {
    return null;
  }

  const navItems: { id: AdminSection; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', label: 'Overview & Audit Log', icon: LayoutDashboard },
    { id: 'students', label: 'Students & CSV Import', icon: Users },
    { id: 'payments', label: 'Dues & Activation Codes', icon: KeyRound },
    { id: 'announcements', label: 'Public Announcements', icon: Megaphone },
    { id: 'timetables', label: 'Timetables & Notices', icon: Calendar },
    { id: 'courses', label: 'Courses & Materials', icon: BookOpen },
    { id: 'media-center', label: 'Media Centre', icon: ImageIcon },
    { id: 'settings', label: 'Portal Settings', icon: Settings },
    { id: 'roadmap', label: 'Active Modules', icon: Activity },
  ];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto flex max-w-7xl flex-col lg:flex-row">
        {/* Desktop Sidebar */}
        <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
          <div className="flex h-full flex-col justify-between p-5">
            <div>
              <p className="px-3 text-xs font-semibold text-[#A87E15]">Administrator Console</p>
              <p className="mt-1 px-3 font-display text-base font-bold text-[#0B1F3A]">
                {user.firstName} {user.surname}
              </p>

              <nav aria-label="Admin sidebar" className="mt-6 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors ${
                        active ? 'bg-[#0B1F3A] text-white' : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => onNavigate('admin-setup')}
                  className="flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span className="truncate">Environment &amp; Setup</span>
                </button>
              </nav>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="mt-8 flex h-10 w-full items-center gap-2.5 rounded-lg border border-slate-200 px-3 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
          <div className="mb-6 flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-medium text-slate-500">
                LASUSTECH CCE · 100 Level Administration
              </p>
              <h1 className="font-display text-xl font-bold text-[#0B1F3A] sm:text-2xl">
                {navItems.find((item) => item.id === section)?.label}
              </h1>
            </div>

            <div className="flex items-center gap-2 lg:hidden">
              <button
                type="button"
                onClick={() => setSidebarOpen((prev) => !prev)}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700"
              >
                {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
                Menu
              </button>
            </div>
          </div>

          {sidebarOpen && (
            <div className="mb-6 rounded-xl border border-slate-200 bg-white p-3 lg:hidden">
              <div className="flex flex-col gap-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setSidebarOpen(false);
                      }}
                      className={`flex h-11 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium ${
                        section === item.id
                          ? 'bg-[#0B1F3A] text-white'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setSidebarOpen(false);
                    onNavigate('admin-setup');
                  }}
                  className="flex h-11 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Environment &amp; Setup
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-1 flex h-11 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              {error}
            </div>
          )}

          {overview?.publicAuthKeyHealthy === false && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-red-300 bg-red-50 p-4 text-xs leading-relaxed text-red-950"
            >
              <p className="font-semibold">
                Action Required: Supabase Public API Key is invalid for this project
              </p>
              <p className="mt-1">
                {overview.publicAuthKeyError ||
                  'SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY does not match SUPABASE_URL.'}{' '}
                Student login, activation, and password recovery cannot sign in until you copy the
                matching public/anon key from <strong>Supabase → Project Settings → API</strong> into
                AI Studio Secrets and Vercel Environment Variables.
              </p>
            </div>
          )}

          {overview?.codePepperConfigured === false && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950"
            >
              <p className="font-semibold">
                Action Required: CODE_PEPPER is missing in server environment variables
              </p>
              <p className="mt-1">
                Activation and recovery code generation and verification are paused so codes never
                stop working after a restart. Add one fixed secret named{' '}
                <code className="font-mono">CODE_PEPPER</code> in both{' '}
                <strong>AI Studio Secrets</strong> and{' '}
                <strong>Vercel → Settings → Environment Variables</strong>, restart/redeploy, then
                issue fresh codes.
              </p>
            </div>
          )}

          {/* One-Time Newly Generated Activation/Recovery Code Panel */}
          {revealedCode && (
            <div className="mb-6 rounded-2xl border border-[#C59B27] bg-[#FBF5E3] p-5 sm:p-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold text-[#A87E15]">
                    {revealedCode.kind === 'RECOVERY'
                      ? 'Single-Use Password Recovery Code (Shown Once)'
                      : 'Single-Use Student Activation Code (Shown Once)'}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-[#0B1F3A]">
                    {revealedCode.student.firstName} {revealedCode.student.surname} ·{' '}
                    <span className="font-mono">{revealedCode.student.matricNumber}</span>
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-700">
                    Only a secure hash is saved in PostgreSQL. Copy this code now and share it
                    privately with the student. Expires{' '}
                    {new Date(revealedCode.expiresAt).toLocaleDateString('en-NG', {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                    })}
                    .
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setRevealedCode(null)}
                  aria-label="Close code display"
                  className="self-end rounded-lg p-1.5 text-slate-600 hover:bg-white/60 sm:self-start"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <div className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 font-mono text-xl font-bold tracking-wider text-[#0B1F3A] tabular-nums">
                  {revealedCode.plaintextCode}
                </div>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53]"
                >
                  {copiedCode ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copiedCode ? 'Copied' : 'Copy Code'}
                </button>
              </div>
            </div>
          )}

          {section === 'overview' && (
            <div className="space-y-8">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {[
                  { label: 'Total Registered Students', value: overview?.stats.totalStudents ?? 0 },
                  { label: 'Activated Accounts', value: overview?.stats.activatedAccounts ?? 0 },
                  { label: 'Paid Students', value: overview?.stats.paidStudents ?? 0 },
                  { label: 'Unpaid Students', value: overview?.stats.unpaidStudents ?? 0 },
                  { label: 'Uploaded Materials', value: overview?.stats.uploadedMaterials ?? 0 },
                  { label: 'Total Announcements', value: overview?.stats.totalAnnouncements ?? 0 },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-slate-200 bg-white p-5">
                    <p className="text-xs font-medium text-slate-500">{stat.label}</p>
                    <p className="mt-2 font-display text-3xl font-bold text-[#0B1F3A] tabular-nums">
                      {loading ? '—' : stat.value}
                    </p>
                  </div>
                ))}
              </div>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-col gap-2 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
                      Recent Detailed Audit &amp; Security Log
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Tracks detailed outcomes, request IDs, student verifications, imports, dues approvals, activation codes, and failures.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={loadAll}
                    disabled={loading}
                    className="inline-flex h-8 items-center gap-1.5 self-start rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    Refresh Logs
                  </button>
                </div>

                {loading ? (
                  <div className="p-6 text-sm text-slate-500">Loading detailed audit records...</div>
                ) : !overview || overview.auditLogs.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">No audit records logged yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-5 py-3">Action &amp; Outcome</th>
                          <th className="px-5 py-3">Summary &amp; Target</th>
                          <th className="px-5 py-3">Detailed Context</th>
                          <th className="px-5 py-3">IP &amp; Timestamp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 align-top">
                        {overview.auditLogs.map((log) => {
                          const { summary, outcome, metadataItems } = formatAuditMetadata(log);
                          const outcomeColor =
                            outcome === 'SUCCESS'
                              ? 'text-emerald-700'
                              : outcome === 'FAILED' || outcome === 'LOCKED' || outcome === 'DENIED'
                                ? 'text-red-700'
                                : 'text-amber-700';

                          return (
                            <tr key={log.id} className="hover:bg-slate-50/70">
                              <td className="px-5 py-3">
                                <p className="font-mono text-xs font-semibold text-[#0B1F3A]">
                                  {log.action}
                                </p>
                                <p className={`mt-0.5 text-[11px] font-semibold ${outcomeColor}`}>
                                  {outcome}
                                </p>
                              </td>
                              <td className="px-5 py-3 text-xs text-slate-700">
                                <p className="font-medium text-slate-900">{summary}</p>
                                <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                                  {log.target_type}
                                  {log.target_id ? ` · ${log.target_id}` : ''}
                                </p>
                              </td>
                              <td className="px-5 py-3 text-xs text-slate-600">
                                {metadataItems.length === 0 ? (
                                  <span className="text-slate-400">No extra details</span>
                                ) : (
                                  <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px]">
                                    {metadataItems.slice(0, 6).map((item) => (
                                      <span key={item.label} className="break-all">
                                        <span className="text-slate-400">{item.label}:</span>{' '}
                                        <span className="text-slate-800">{item.value}</span>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-5 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                                <p>{new Date(log.created_at).toLocaleString('en-NG')}</p>
                                <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                                  {log.ip_address || 'IP unavailable'}
                                </p>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {section === 'students' && (
            <div className="space-y-6">
              {overview?.readiness && (
                <section className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="font-display text-sm font-semibold text-[#0B1F3A]">
                        Student Verification Readiness Breakdown
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-600">
                        Students can pass Step 1 verification only when they are 100L CCE, Dues
                        PAID, Not Activated, and have an active{' '}
                        <code className="font-mono">CCE-XXXX-XXX</code> code issued.
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
                    {[
                      {
                        label: 'Ready to Verify',
                        value: overview.readiness.readyToVerify,
                        tone: 'text-emerald-700',
                        filter: 'READY_TO_VERIFY' as const,
                      },
                      {
                        label: 'Paid · Needs Code',
                        value: overview.readiness.paidNeedsCode,
                        tone: 'text-amber-700',
                        filter: 'NEEDS_CODE' as const,
                      },
                      {
                        label: 'Dues Unpaid',
                        value: overview.readiness.unpaidOrPending,
                        tone: 'text-slate-700',
                        filter: 'UNPAID' as const,
                      },
                      {
                        label: 'Ineligible Dept/Level',
                        value: overview.readiness.ineligibleDeptOrLevel,
                        tone: 'text-red-700',
                        filter: 'INELIGIBLE' as const,
                      },
                      {
                        label: 'Already Activated',
                        value: overview.readiness.alreadyActivated,
                        tone: 'text-[#0B1F3A]',
                        filter: 'ALL' as const,
                      },
                    ].map((card) => (
                      <button
                        key={card.label}
                        type="button"
                        onClick={() => setPaymentFilter(card.filter)}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-left transition-colors hover:border-[#0B1F3A]/40 hover:bg-white"
                      >
                        <p className="text-[11px] font-medium text-slate-500">{card.label}</p>
                        <p className={`mt-1 font-display text-xl font-bold tabular-nums ${card.tone}`}>
                          {card.value}
                        </p>
                      </button>
                    ))}
                  </div>

                  {overview.recentVerificationFailures &&
                    overview.recentVerificationFailures.length > 0 && (
                      <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5">
                        <p className="text-xs font-semibold text-amber-950">
                          Latest Failed Student Verification Attempts (Why Verification Rejected):
                        </p>
                        <ul className="mt-2 space-y-1 text-xs text-amber-900">
                          {overview.recentVerificationFailures.slice(0, 6).map((fail) => {
                            const matric = String(fail.details?.matricNumber || 'Unknown');
                            const reason = String(fail.details?.reason || fail.action);
                            const summary = String(fail.details?.summary || reason);
                            return (
                              <li key={fail.id} className="flex flex-wrap items-baseline gap-x-2">
                                <span className="font-mono font-semibold">{matric}</span>
                                <span>— {summary}</span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                </section>
              )}

              {/* Individual Add + CSV Import */}
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
                <section className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-center gap-2 text-[#0B1F3A]">
                    <UserPlus className="h-5 w-5 text-[#A87E15]" />
                    <h2 className="font-display text-base font-semibold">Add Student Individually</h2>
                  </div>
                  <form onSubmit={handleAddStudent} className="mt-4 space-y-3.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="add-fn" className="block text-xs font-semibold text-slate-700">
                          First Name
                        </label>
                        <input
                          id="add-fn"
                          type="text"
                          required
                          value={newFirstName}
                          onChange={(e) => setNewFirstName(e.target.value)}
                          placeholder="John"
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label htmlFor="add-sn" className="block text-xs font-semibold text-slate-700">
                          Surname
                        </label>
                        <input
                          id="add-sn"
                          type="text"
                          required
                          value={newSurname}
                          onChange={(e) => setNewSurname(e.target.value)}
                          placeholder="Doe"
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="add-other" className="block text-xs font-semibold text-slate-700">
                          Other Names (Optional)
                        </label>
                        <input
                          id="add-other"
                          type="text"
                          value={newOtherNames}
                          onChange={(e) => setNewOtherNames(e.target.value)}
                          placeholder="Middle / other names"
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label htmlFor="add-mat" className="block text-xs font-semibold text-slate-700">
                          12-Digit Matriculation Number
                        </label>
                        <input
                          id="add-mat"
                          type="text"
                          inputMode="numeric"
                          required
                          pattern="^260403010\d{3}$"
                          value={newMatric}
                          onChange={(e) => setNewMatric(e.target.value)}
                          placeholder="260403010002"
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm focus:border-[#0B1F3A] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="add-pay" className="block text-xs font-semibold text-slate-700">
                        Initial Payment Status
                      </label>
                      <select
                        id="add-pay"
                        value={newPaymentStatus}
                        onChange={(e) => setNewPaymentStatus(e.target.value as 'UNPAID' | 'PAID')}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                      >
                        <option value="UNPAID">UNPAID</option>
                        <option value="PAID">PAID (Verified)</option>
                      </select>
                    </div>

                    <button
                      type="submit"
                      disabled={addingStudent}
                      className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                    >
                      {addingStudent ? 'Adding...' : 'Add Student Record'}
                    </button>
                  </form>
                </section>

                <section className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[#0B1F3A]">
                      <Upload className="h-5 w-5 text-[#A87E15]" />
                      <h2 className="font-display text-base font-semibold">CSV Student Import</h2>
                    </div>
                    <button
                      type="button"
                      onClick={handleDownloadCsvTemplate}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download Template
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-600">
                    Columns: <code>first_name,surname,other_names,matric_number,department,level,payment_status</code>
                    <br />
                    Matric numbers must be 12 digits beginning with <code>260403010</code>.
                  </p>

                  <label className="mt-4 flex cursor-pointer items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm font-medium text-slate-700 hover:bg-slate-100">
                    <span>Choose CSV file to preview</span>
                    <input type="file" accept=".csv,text/csv" onChange={handleCsvFileChange} className="sr-only" />
                  </label>

                  {csvRows.length > 0 && (
                    <div className="mt-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#0B1F3A]">
                          Preview: {csvRows.length} row(s) · {csvRows.filter((r) => !r.error).length} valid
                        </p>
                        <button
                          type="button"
                          onClick={handleSwapCsvNames}
                          className="inline-flex h-7 items-center rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Swap First Name &amp; Surname
                        </button>
                      </div>
                      <div className="max-h-48 overflow-auto rounded-lg border border-slate-200 text-xs">
                        <table className="w-full text-left">
                          <thead className="bg-slate-50 font-semibold text-slate-600">
                            <tr>
                              <th className="px-3 py-2">Matric</th>
                              <th className="px-3 py-2">First Name</th>
                              <th className="px-3 py-2">Surname (Verified)</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {csvRows.map((row, idx) => (
                              <tr key={`${row.matric_number}-${idx}`}>
                                <td className="px-3 py-1.5 font-mono">{row.matric_number || '—'}</td>
                                <td className="px-3 py-1.5">{row.first_name || '—'}</td>
                                <td className="px-3 py-1.5 font-semibold text-[#0B1F3A]">
                                  {row.surname || '—'}
                                </td>
                                <td className={`px-3 py-1.5 ${row.error ? 'text-red-700' : 'text-emerald-700'}`}>
                                  {row.error || `${row.payment_status} · ${row.level}L`}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <label className="flex items-start gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={confirmVerifiedCsvPayments}
                          onChange={(e) => setConfirmVerifiedCsvPayments(e.target.checked)}
                          className="mt-0.5 rounded border-slate-300"
                        />
                        <span>
                          I have verified receipts for rows marked <code>PAID</code> (unchecked rows
                          default to <code>UNPAID</code>).
                        </span>
                      </label>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleConfirmCsvImport}
                          disabled={importingCsv}
                          className="inline-flex h-9 items-center rounded-lg bg-[#0B1F3A] px-3.5 text-xs font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                        >
                          {importingCsv ? 'Importing...' : 'Confirm Import'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setCsvRows([])}
                          className="inline-flex h-9 items-center rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-700"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  )}

                  {csvImportResult && (
                    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
                      <p className="font-semibold text-[#0B1F3A]">
                        Import summary: {csvImportResult.importedCount} imported ·{' '}
                        {csvImportResult.skipped.length} skipped
                      </p>
                      <p className="mt-1 text-slate-600">
                        Next step: Open <strong>Dues &amp; Activation Codes</strong> to approve dues
                        (if UNPAID) and generate each student&apos;s single-use{' '}
                        <code className="font-mono">CCE-XXXX-XXX</code> code before they verify.
                      </p>
                      {csvImportResult.skipped.length > 0 && (
                        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-red-700">
                          {csvImportResult.skipped.slice(0, 8).map((item, idx) => (
                            <li key={`${item.matricNumber}-${idx}`}>
                              <span className="font-mono">{item.matricNumber}</span>: {item.reason}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              </div>

              {editingStudent && (
                <section className="rounded-xl border border-[#C59B27] bg-[#FBF5E3] p-6">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-[#A87E15]">
                        Edit Registered Student Record
                      </p>
                      <h2 className="mt-1 font-display text-lg font-semibold text-[#0B1F3A]">
                        <span className="font-mono">{editingStudent.matric_number}</span> · Fix
                        Names, Department, or Level
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditingStudent(null)}
                      aria-label="Close student editor"
                      className="rounded-lg p-1.5 text-slate-600 hover:bg-white/60"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <form onSubmit={handleSaveEditStudent} className="mt-4 space-y-3.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label htmlFor="edit-fn" className="block text-xs font-semibold text-slate-700">
                          First Name
                        </label>
                        <input
                          id="edit-fn"
                          type="text"
                          required
                          value={editFirstName}
                          onChange={(e) => setEditFirstName(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="edit-sn" className="block text-xs font-semibold text-slate-700">
                          Surname (Used for Verification)
                        </label>
                        <input
                          id="edit-sn"
                          type="text"
                          required
                          value={editSurname}
                          onChange={(e) => setEditSurname(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="edit-other" className="block text-xs font-semibold text-slate-700">
                          Other Names
                        </label>
                        <input
                          id="edit-other"
                          type="text"
                          value={editOtherNames}
                          onChange={(e) => setEditOtherNames(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="edit-dept" className="block text-xs font-semibold text-slate-700">
                          Department
                        </label>
                        <input
                          id="edit-dept"
                          type="text"
                          required
                          value={editDepartment}
                          onChange={(e) => setEditDepartment(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="edit-level" className="block text-xs font-semibold text-slate-700">
                          Level
                        </label>
                        <select
                          id="edit-level"
                          value={editLevel}
                          onChange={(e) => setEditLevel(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        >
                          <option value="100">100</option>
                          <option value="200">200</option>
                          <option value="300">300</option>
                          <option value="400">400</option>
                          <option value="500">500</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="submit"
                        disabled={savingEdit}
                        className="inline-flex h-10 items-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                      >
                        {savingEdit ? 'Saving...' : 'Save Student Changes'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditFirstName(editSurname);
                          setEditSurname(editFirstName);
                        }}
                        className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Swap First Name &amp; Surname
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingStudent(null)}
                        className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* Search, Filter & Registry Table */}
              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by name or matriculation number..."
                    className="h-10 w-full max-w-sm rounded-lg border border-slate-300 px-3.5 text-sm focus:border-[#0B1F3A] focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        { id: 'ALL', label: 'ALL' },
                        { id: 'READY_TO_VERIFY', label: 'READY' },
                        { id: 'NEEDS_CODE', label: 'NEEDS CODE' },
                        { id: 'UNPAID', label: 'UNPAID' },
                        { id: 'PAID', label: 'PAID' },
                        { id: 'INELIGIBLE', label: 'INELIGIBLE' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setPaymentFilter(item.id)}
                        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          paymentFilter === item.id
                            ? 'bg-white text-[#0B1F3A] shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredStudents.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No matching student records found. Add a student or upload a CSV above.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-5 py-3">Matric Number</th>
                          <th className="px-5 py-3">Surname &amp; First Name</th>
                          <th className="px-5 py-3">Dues Status</th>
                          <th className="px-5 py-3">Verification Readiness</th>
                          <th className="px-5 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {filteredStudents.map((s) => {
                          const eligibleDeptLevel =
                            isClientCivilEngineeringDepartment(s.department || '') && s.level === 100;
                          const readinessLabel =
                            s.readinessStatus === 'READY_TO_VERIFY'
                              ? 'Ready (Code Issued)'
                              : s.readinessStatus === 'NEEDS_CODE'
                                ? 'Needs Activation Code'
                                : s.readinessStatus === 'UNPAID'
                                  ? 'Dues Unpaid'
                                  : s.readinessStatus === 'INELIGIBLE'
                                    ? 'Ineligible Dept/Level'
                                    : s.readinessStatus === 'SUSPENDED'
                                      ? 'Suspended'
                                      : s.activation_status === 'ACTIVATED'
                                        ? 'Activated'
                                        : s.activation_status;
                          const readinessClass =
                            s.readinessStatus === 'READY_TO_VERIFY' || s.activation_status === 'ACTIVATED'
                              ? 'text-emerald-700 font-semibold'
                              : s.readinessStatus === 'INELIGIBLE' || s.readinessStatus === 'SUSPENDED'
                                ? 'text-red-700 font-semibold'
                                : 'text-amber-700 font-semibold';

                          return (
                            <tr key={s.id} className="hover:bg-slate-50/70">
                              <td className="px-5 py-3 font-mono text-xs font-semibold text-[#0B1F3A]">
                                {s.matric_number}
                              </td>
                              <td className="px-5 py-3 text-sm text-slate-800">
                                <p>
                                  <span className="font-semibold text-[#0B1F3A]">{s.surname}</span>,{' '}
                                  {s.first_name}
                                  {s.other_names ? ` ${s.other_names}` : ''}
                                </p>
                                <p
                                  className={`mt-0.5 text-[11px] ${
                                    eligibleDeptLevel ? 'text-slate-500' : 'font-semibold text-amber-700'
                                  }`}
                                >
                                  {s.department} · {s.level}L
                                  {!eligibleDeptLevel ? ' (Ineligible — click Edit)' : ''}
                                </p>
                              </td>
                              <td className="px-5 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-xs font-semibold ${
                                      s.payment_status === 'PAID'
                                        ? 'text-emerald-700'
                                        : s.payment_status === 'REJECTED'
                                          ? 'text-red-700'
                                          : 'text-amber-700'
                                    }`}
                                  >
                                    {s.payment_status}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={busyStudentId === s.id}
                                    onClick={() =>
                                      handleQuickPaymentStatus(
                                        s,
                                        s.payment_status === 'PAID' ? 'UNPAID' : 'PAID',
                                      )
                                    }
                                    className={`inline-flex h-7 items-center rounded-md border px-2 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                                      s.payment_status === 'PAID'
                                        ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                        : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {s.payment_status === 'PAID' ? 'Mark Unpaid' : 'Mark Paid'}
                                  </button>
                                </div>
                              </td>
                              <td className={`px-5 py-3 text-xs ${readinessClass}`}>
                                {readinessLabel}
                              </td>
                              <td className="px-5 py-3 text-right">
                                <div className="inline-flex flex-wrap items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditStudent(s)}
                                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                    Edit
                                  </button>
                                  {s.activation_status !== 'NOT_ACTIVATED' && (
                                    <button
                                      type="button"
                                      disabled={busyStudentId === s.id}
                                      onClick={() => handleToggleSuspend(s)}
                                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                    >
                                      <Ban className="h-3.5 w-3.5" />
                                      {s.activation_status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}
                                    </button>
                                  )}
                                  {s.activation_status === 'ACTIVATED' && (
                                    <button
                                      type="button"
                                      disabled={busyStudentId === s.id}
                                      onClick={() => handleGenerateRecoveryCode(s.id)}
                                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#0B1F3A] hover:bg-slate-50"
                                    >
                                      <KeyRound className="h-3.5 w-3.5" />
                                      Recovery Code
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {section === 'payments' && (
            <div className="space-y-6">

              {/* Record Payment Drawer/Panel */}
              {selectedPaymentStudent && (
                <section className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-[#A87E15]">
                        Attach Optional Transaction Reference or Receipt
                      </p>
                      <h2 className="mt-1 font-display text-lg font-semibold text-[#0B1F3A]">
                        {selectedPaymentStudent.first_name} {selectedPaymentStudent.surname} ·{' '}
                        <span className="font-mono">{selectedPaymentStudent.matric_number}</span>
                      </h2>
                      <p className="mt-1 text-xs text-slate-600">
                        Use the <strong>Mark Paid / Mark Unpaid</strong> button beside each student
                        to change status directly. Use this optional form only when saving a receipt
                        file or transaction number.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPaymentStudent(null);
                        setReceiptFile(null);
                      }}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Amount (NGN)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Payment Date
                      </label>
                      <input
                        type="date"
                        value={payDate}
                        onChange={(e) => setPayDate(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Transaction Number / ID <span className="font-normal text-slate-500">(Optional)</span>
                      </label>
                      <input
                        type="text"
                        value={payReceipt}
                        onChange={(e) => setPayReceipt(e.target.value)}
                        placeholder="Optional: Bank / OPay Ref / Receipt ID"
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                      />
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Payment Receipt Image / PDF <span className="font-normal text-slate-500">(Optional)</span>
                      </label>
                      <div className="mt-1 flex flex-wrap items-center gap-3">
                        <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-100">
                          <ImageIcon className="h-4 w-4 text-[#A87E15]" />
                          <span>{receiptFile ? 'Change Receipt File' : 'Upload Receipt Image'}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
                            onChange={handleReceiptFileChange}
                            className="hidden"
                          />
                        </label>
                        {receiptFile && (
                          <div className="flex items-center gap-2 text-xs text-slate-700">
                            <span className="max-w-[180px] truncate font-medium">
                              {receiptFile.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => setReceiptFile(null)}
                              className="text-xs font-semibold text-red-700 hover:underline"
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                      {receiptPreviewUrl && (
                        <div className="mt-2.5 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-2">
                          <img
                            src={receiptPreviewUrl}
                            alt="Selected payment receipt preview"
                            className="max-h-36 w-auto rounded object-contain"
                          />
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Notes <span className="font-normal text-slate-500">(Optional)</span>
                      </label>
                      <input
                        type="text"
                        value={payNotes}
                        onChange={(e) => setPayNotes(e.target.value)}
                        placeholder="e.g. Cash paid / Transfer verified at CCE 100L desk"
                        className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={submittingPayment}
                      onClick={() => handleRecordPayment('APPROVED')}
                      className="inline-flex h-10 items-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                    >
                      {uploadingReceipt
                        ? 'Uploading Receipt...'
                        : submittingPayment
                          ? 'Saving...'
                          : 'Save Receipt & Mark Paid'}
                    </button>
                    <button
                      type="button"
                      disabled={submittingPayment}
                      onClick={() => {
                        setSelectedPaymentStudent(null);
                        setReceiptFile(null);
                      }}
                      className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {/* Dues & Activation Code Control Table */}
              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
                      Student Dues &amp; Single-Use Activation Codes (CCE-XXXX-XXX)
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Click <strong>Mark Paid</strong> or <strong>Mark Unpaid</strong> beside a
                      student to change payment status immediately. Optional receipt images or
                      transaction IDs can be attached per student.
                    </p>
                  </div>

                  {confirmRevokeAllCodes ? (
                    <div className="flex flex-wrap items-center gap-2 self-start rounded-lg border border-red-200 bg-red-50 px-3 py-2 sm:self-center">
                      <span className="text-xs font-medium text-red-900">
                        Revoke all unused codes?
                      </span>
                      <button
                        type="button"
                        disabled={revokingAllCodes}
                        onClick={handleRevokeAllUnusedCodes}
                        className="inline-flex h-8 items-center rounded-md bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                      >
                        {revokingAllCodes ? 'Revoking...' : 'Confirm Revoke All'}
                      </button>
                      <button
                        type="button"
                        disabled={revokingAllCodes}
                        onClick={() => setConfirmRevokeAllCodes(false)}
                        className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeAllCodes(true)}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 self-start rounded-lg border border-red-300 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 sm:self-center"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Revoke All Unused Codes
                    </button>
                  )}
                </div>

                {students.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No students registered yet. Add students under Students &amp; CSV Import.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-5 py-3">Student</th>
                          <th className="px-5 py-3">Dues Status</th>
                          <th className="px-5 py-3">Code Status</th>
                          <th className="px-5 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {students.map((s) => {
                          const codeInfo = s.activationCodeStatus;
                          const hasActiveCode = codeInfo?.status === 'ACTIVE';

                          return (
                            <tr key={s.id} className="hover:bg-slate-50/70">
                              <td className="px-5 py-3">
                                <p className="font-medium text-slate-900">
                                  {s.first_name} {s.surname}
                                </p>
                                <p className="font-mono text-xs text-slate-500">{s.matric_number}</p>
                              </td>
                              <td className="px-5 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-xs font-semibold ${
                                      s.payment_status === 'PAID'
                                        ? 'text-emerald-700'
                                        : s.payment_status === 'REJECTED'
                                          ? 'text-red-700'
                                          : 'text-amber-700'
                                    }`}
                                  >
                                    {s.payment_status}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={busyStudentId === s.id}
                                    onClick={() =>
                                      handleQuickPaymentStatus(
                                        s,
                                        s.payment_status === 'PAID' ? 'UNPAID' : 'PAID',
                                      )
                                    }
                                    className={`inline-flex h-7 items-center rounded-md border px-2 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                                      s.payment_status === 'PAID'
                                        ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                        : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {s.payment_status === 'PAID' ? 'Mark Unpaid' : 'Mark Paid'}
                                  </button>
                                </div>
                              </td>
                              <td className="px-5 py-3 text-xs text-slate-600">
                                {s.activation_status === 'ACTIVATED' ? (
                                  <span className="font-semibold text-emerald-700">
                                    Account Activated
                                  </span>
                                ) : !codeInfo ? (
                                  <span>No code issued</span>
                                ) : (
                                  <span>
                                    {codeInfo.status} · Exp{' '}
                                    {new Date(codeInfo.expires_at).toLocaleDateString('en-NG')}
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3 text-right">
                                <div className="inline-flex flex-wrap items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedPaymentStudent(s);
                                        setReceiptFile(null);
                                        setPayReceipt('');
                                        setPayNotes('');
                                      }}
                                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      <CreditCard className="h-3.5 w-3.5" />
                                      Attach Receipt
                                    </button>

                                  {s.activation_status === 'ACTIVATED' ? (
                                    <button
                                      type="button"
                                      disabled={busyStudentId === s.id}
                                      onClick={() => handleGenerateRecoveryCode(s.id)}
                                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#0B1F3A] hover:bg-slate-50"
                                    >
                                      <KeyRound className="h-3.5 w-3.5" />
                                      Recovery Code
                                    </button>
                                  ) : s.activation_status === 'SUSPENDED' ? (
                                    <span className="text-xs font-medium text-red-700">
                                      Suspended (Reactivate first)
                                    </span>
                                  ) : s.payment_status !== 'PAID' ? (
                                    <span className="text-xs text-slate-400">
                                      Mark PAID to issue code
                                    </span>
                                  ) : hasActiveCode ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busyStudentId === s.id}
                                        onClick={() => handleRevokeActivationCode(s.id, false)}
                                        className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50"
                                      >
                                        Revoke
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busyStudentId === s.id}
                                        onClick={() => handleRevokeActivationCode(s.id, true)}
                                        className="inline-flex h-8 items-center gap-1 rounded-md bg-[#0B1F3A] px-2.5 text-xs font-semibold text-white hover:bg-[#132E53]"
                                      >
                                        <RefreshCw className="h-3.5 w-3.5" />
                                        Revoke &amp; Replace
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={busyStudentId === s.id}
                                      onClick={() => handleGenerateActivationCode(s.id)}
                                      className="inline-flex h-8 items-center gap-1 rounded-md bg-[#0B1F3A] px-2.5 text-xs font-semibold text-white hover:bg-[#132E53]"
                                    >
                                      <KeyRound className="h-3.5 w-3.5" />
                                      Generate Code
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Payment History */}
              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-4">
                  <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
                    Payment History &amp; Uploaded Receipts
                  </h2>
                </div>
                {payments.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    No itemized payment receipts recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-5 py-3">Student</th>
                          <th className="px-5 py-3">Amount</th>
                          <th className="px-5 py-3">Transaction ID / Ref</th>
                          <th className="px-5 py-3">Receipt</th>
                          <th className="px-5 py-3">Date</th>
                          <th className="px-5 py-3">Decision</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {payments.map((p) => (
                          <tr key={p.id}>
                            <td className="px-5 py-3 text-xs">
                              <span className="font-medium text-slate-900">
                                {p.students?.first_name} {p.students?.surname}
                              </span>{' '}
                              <span className="font-mono text-slate-500">
                                ({p.students?.matric_number})
                              </span>
                            </td>
                            <td className="px-5 py-3 font-mono text-xs tabular-nums">
                              ₦{p.amount_ngn.toLocaleString('en-NG')}
                            </td>
                            <td className="px-5 py-3 font-mono text-xs text-slate-700">
                              {p.transaction_id || p.receipt_reference}
                            </td>
                            <td className="px-5 py-3 text-xs">
                              {isSafeHttpUrl(p.receipt_signed_url) ? (
                                p.receipt_mime_type === 'application/pdf' ? (
                                  <a
                                    href={p.receipt_signed_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                                  >
                                    <FileText className="h-3.5 w-3.5 text-[#A87E15]" />
                                    PDF Receipt
                                    <ExternalLink className="h-3 w-3 text-slate-400" />
                                  </a>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewReceiptPayment(p)}
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                                  >
                                    <Eye className="h-3.5 w-3.5 text-[#A87E15]" />
                                    View Receipt
                                  </button>
                                )
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="px-5 py-3 text-xs text-slate-600 tabular-nums">
                              {p.payment_date}
                            </td>
                            <td
                              className={`px-5 py-3 text-xs font-semibold ${
                                p.status === 'APPROVED' ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {p.status}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Inline Receipt Image Preview Modal */}
              {previewReceiptPayment && isSafeHttpUrl(previewReceiptPayment.receipt_signed_url) && (
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Payment receipt preview"
                  className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
                >
                  <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-xl border border-slate-200 bg-white p-5">
                    <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
                      <div>
                        <p className="text-xs font-semibold text-[#A87E15]">
                          Uploaded Payment Receipt
                        </p>
                        <h3 className="mt-0.5 font-display text-base font-semibold text-[#0B1F3A]">
                          {previewReceiptPayment.students?.first_name}{' '}
                          {previewReceiptPayment.students?.surname} ·{' '}
                          <span className="font-mono">
                            {previewReceiptPayment.students?.matric_number}
                          </span>
                        </h3>
                        <p className="mt-1 font-mono text-xs text-slate-600">
                          ₦{previewReceiptPayment.amount_ngn.toLocaleString('en-NG')} ·{' '}
                          {previewReceiptPayment.transaction_id ||
                            previewReceiptPayment.receipt_reference}{' '}
                          · {previewReceiptPayment.payment_date}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewReceiptPayment(null)}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-2">
                      <img
                        src={previewReceiptPayment.receipt_signed_url}
                        alt={previewReceiptPayment.receipt_file_name || 'Payment receipt'}
                        referrerPolicy="no-referrer"
                        className="mx-auto max-h-[60vh] w-auto object-contain"
                      />
                    </div>
                    <div className="mt-4 flex items-center justify-end gap-3">
                      <a
                        href={previewReceiptPayment.receipt_signed_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50"
                      >
                        Open Original <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => setPreviewReceiptPayment(null)}
                        className="inline-flex h-9 items-center rounded-lg bg-[#0B1F3A] px-4 text-xs font-semibold text-white hover:bg-[#132E53]"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'announcements' && (
            <AdminAnnouncementsPanel authFetch={authFetch} onStatsChanged={loadAll} />
          )}

          {section === 'timetables' && <AdminTimetablesPanel authFetch={authFetch} />}

          {section === 'courses' && (
            <AdminCoursesMaterialsPanel authFetch={authFetch} onStatsChanged={loadAll} />
          )}

          {section === 'media-center' && <AdminMediaCenterPanel authFetch={authFetch} />}

          {section === 'settings' && (
            <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="font-display text-lg font-semibold text-[#0B1F3A]">
                Departmental Class Dues &amp; Support Contact
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Configure the expected 100-level class dues amount (default ₦500) and support desk
                details shown on the public homepage.
              </p>

              <form onSubmit={handleSaveSettings} className="mt-6 space-y-4">
                <div>
                  <label
                    htmlFor="class-dues-amount"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Class Dues Amount (NGN)
                  </label>
                  <input
                    id="class-dues-amount"
                    type="number"
                    min={0}
                    required
                    value={duesAmount}
                    onChange={(e) => setDuesAmount(e.target.value)}
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900 tabular-nums focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="support-email"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Support Email Address
                  </label>
                  <input
                    id="support-email"
                    type="email"
                    required
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="support-office"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    In-Person Support Desk Location
                  </label>
                  <input
                    id="support-office"
                    type="text"
                    required
                    value={supportOffice}
                    onChange={(e) => setSupportOffice(e.target.value)}
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex h-11 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </form>
            </section>
          )}

          {section === 'roadmap' && (
            <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {[
                {
                  phase: 'Active Now',
                  title: 'Public Announcements (Image & Video)',
                  icon: Megaphone,
                  actionSection: 'announcements' as const,
                  summary:
                    'Publish pinned notices, orientation photos, and announcement videos directly to the public homepage and Student Dashboard.',
                },
                {
                  phase: 'Active Now',
                  title: 'Timetables & Lecturer Notices',
                  icon: Calendar,
                  actionSection: 'timetables' as const,
                  summary:
                    'Manage departmental lectures, practical labs, university general timetables, exam schedules, and lecturer notices.',
                },
                {
                  phase: 'Active Now',
                  title: 'Course Materials & Past Questions',
                  icon: BookOpen,
                  actionSection: 'courses' as const,
                  summary:
                    'Edit 100-level COET/CCE courses, add remaining courses, and upload protected PDFs and past questions.',
                },
                {
                  phase: 'Active Now',
                  title: 'Departmental Media Centre',
                  icon: ImageIcon,
                  actionSection: 'media-center' as const,
                  summary:
                    'Share verified departmental event photos, posters, and orientation videos via private storage (Students Only or Public).',
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.title} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6">
                    <div>
                      <div className="flex items-center justify-between">
                        <Icon className="h-5 w-5 text-[#A87E15]" />
                        <span
                          className={`text-xs font-semibold ${
                            item.phase === 'Active Now' ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {item.phase}
                        </span>
                      </div>
                      <h3 className="mt-3 font-display text-base font-semibold text-[#0B1F3A]">
                        {item.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{item.summary}</p>
                    </div>
                    {item.actionSection && (
                      <button
                        type="button"
                        onClick={() => setSection(item.actionSection)}
                        className="mt-4 inline-flex h-9 self-start items-center rounded-lg bg-[#0B1F3A] px-3.5 text-xs font-semibold text-white hover:bg-[#132E53]"
                      >
                        Open Workspace
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
