export type PortalRoute =
  | 'home'
  | 'student-login'
  | 'student-activate'
  | 'student-dashboard'
  | 'admin-login'
  | 'admin-dashboard'
  | 'admin-setup';

export interface EnvStatus {
  supabaseUrlPresent: boolean;
  supabaseAnonKeyPresent: boolean;
  supabaseServiceRolePresent: boolean;
  codePepperPresent: boolean;
  adminActivationCodeEnvPresent?: boolean;
  isConfigured: boolean;
  missingVars: string[];
  bootstrapKeyRequired: boolean;
  runtimeSource?: string;
}

export interface SetupStatus {
  connected: boolean;
  schemaReady: boolean;
  needsUpgradeMigration?: boolean;
  needsMediaUpgradeMigration?: boolean;
  hasAdmin: boolean;
  publicAuthKeyHealthy?: boolean;
  publicAuthKeyError?: string | null;
  env: EnvStatus;
  message: string;
}

export type AnnouncementCategory =
  | 'general'
  | 'urgent'
  | 'academic'
  | 'practical'
  | 'timetable'
  | 'administrative';

export interface PublicAnnouncement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  is_public: boolean;
  is_pinned: boolean;
  published_at: string;
  created_at?: string;
  media_type?: 'none' | 'image' | 'video';
  media_bucket?: string | null;
  media_path?: string | null;
  media_mime_type?: string | null;
  media_file_name?: string | null;
  external_media_url?: string | null;
  media_signed_url?: string | null;
}

export type TimetableScheduleType =
  | 'lecture'
  | 'practical'
  | 'university_timetable'
  | 'exam'
  | 'lecturer_notice';

export interface TimetableNoticeRecord {
  id: string;
  schedule_type: TimetableScheduleType;
  title: string | null;
  course_code: string;
  course_title: string;
  lecturer_name: string;
  venue: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  specific_date: string | null;
  notes: string | null;
  is_public: boolean;
  attachment_bucket: string | null;
  attachment_path: string | null;
  attachment_mime_type: string | null;
  attachment_file_name: string | null;
  attachment_signed_url: string | null;
  created_at?: string;
}

export interface PublicSettings {
  portal_name: string;
  department_name: string;
  active_level: number;
  support_email: string;
  support_office: string;
}

export interface CourseRecord {
  id: string;
  course_code: string;
  course_title: string;
  level: number;
  semester: string;
  units: number;
  description: string | null;
  created_at?: string;
}

export type CourseMaterialType = 'note' | 'handout' | 'past_question';

export interface CourseMaterialRecord {
  id: string;
  course_id: string;
  title: string;
  description: string | null;
  material_type: CourseMaterialType;
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  signed_url: string | null;
  created_at: string;
}

export type MediaCenterCategory =
  | 'events'
  | 'departmental'
  | 'orientation'
  | 'posters'
  | 'laboratory';

export interface MediaCenterItem {
  id: string;
  title: string;
  description: string | null;
  category: MediaCenterCategory | string;
  media_type: 'image' | 'poster' | 'video';
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
  file_name: string | null;
  external_media_url: string | null;
  is_public: boolean;
  media_signed_url: string | null;
  created_at: string;
}

export interface PublicOverview {
  connected: boolean;
  schemaReady: boolean;
  settings: PublicSettings | null;
  announcements: PublicAnnouncement[];
  timetables?: TimetableNoticeRecord[];
  publicMedia?: MediaCenterItem[];
}

export interface AuthUser {
  id: string;
  email: string;
  role: 'admin' | 'student';
  username?: string | null;
  firstName: string;
  surname: string;
  matricNumber: string | null;
}

export interface StudentRecord {
  id: string;
  user_id?: string | null;
  first_name: string;
  surname: string;
  other_names?: string | null;
  matric_number: string;
  department: string;
  level: number;
  payment_status: 'PAID' | 'UNPAID' | 'PENDING' | 'REJECTED';
  activation_status: 'NOT_ACTIVATED' | 'ACTIVATED' | 'SUSPENDED';
  created_at?: string;
  activationCodeStatus?: {
    id: string;
    status: 'ACTIVE' | 'EXPIRED' | 'USED' | 'REVOKED';
    expires_at: string;
    created_at: string;
  } | null;
  readinessStatus?:
    | 'READY_TO_VERIFY'
    | 'NEEDS_CODE'
    | 'UNPAID'
    | 'INELIGIBLE'
    | 'ACTIVATED'
    | 'SUSPENDED';
}

export interface GeneratedCodePayload {
  plaintextCode: string;
  expiresAt: string;
  kind: 'ACTIVATION' | 'RECOVERY';
  student: {
    id: string;
    firstName: string;
    surname: string;
    matricNumber: string;
  };
}

export interface PaymentHistoryRecord {
  id: string;
  amount_ngn: number;
  payment_date: string;
  receipt_reference: string;
  transaction_id?: string | null;
  receipt_bucket?: string | null;
  receipt_path?: string | null;
  receipt_mime_type?: string | null;
  receipt_file_name?: string | null;
  receipt_signed_url?: string | null;
  status: 'APPROVED' | 'REJECTED';
  notes: string | null;
  created_at: string;
  students: {
    id: string;
    first_name: string;
    surname: string;
    matric_number: string;
  } | null;
}

export interface AdminStats {
  totalStudents: number;
  activatedAccounts: number;
  paidStudents: number;
  unpaidStudents: number;
  uploadedMaterials: number;
  totalAnnouncements: number;
}

export interface PortalSettingsRecord {
  id: number;
  portal_name: string;
  department_name: string;
  active_level: number;
  class_dues_amount_ngn: number;
  support_email: string;
  support_office: string;
  updated_at: string;
}

export interface AuditLogRecord {
  id: string;
  actor_id?: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Record<string, unknown>;
  ip_address?: string | null;
  created_at: string;
}

export interface StudentReadinessSummary {
  readyToVerify: number;
  paidNeedsCode: number;
  unpaidOrPending: number;
  ineligibleDeptOrLevel: number;
  alreadyActivated: number;
  suspended: number;
}

export interface AdminOverview {
  stats: AdminStats;
  readiness?: StudentReadinessSummary;
  recentVerificationFailures?: {
    id: string;
    action: string;
    target_id: string | null;
    details: Record<string, unknown>;
    created_at: string;
  }[];
  settings: PortalSettingsRecord | null;
  auditLogs: AuditLogRecord[];
  codePepperConfigured?: boolean;
  publicAuthKeyHealthy?: boolean;
  publicAuthKeyError?: string | null;
  mediaSchemaUpgraded?: boolean;
}

export interface StudentDashboardData {
  student: StudentRecord;
  announcements: PublicAnnouncement[];
  timetables?: TimetableNoticeRecord[];
  courses: CourseRecord[];
  courseMaterials?: CourseMaterialRecord[];
  mediaItems?: MediaCenterItem[];
  support: {
    support_email: string;
    support_office: string;
  } | null;
}
