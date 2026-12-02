-- ============================================================================
-- LASUSTECH CCE Student Portal — Initial PostgreSQL Schema & RLS Policies
-- Department: Civil & Construction Engineering (100 Level)
-- Run this entire script inside your Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- Enable UUID generation extension
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. PROFILES TABLE (Linked to Supabase Auth users)
-- Stores user role ('student' or 'admin') and account active status.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
  username TEXT UNIQUE,
  first_name TEXT NOT NULL,
  surname TEXT NOT NULL,
  matric_number TEXT UNIQUE,
  recovery_email TEXT,
  admin_code_hash TEXT,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. HELPER FUNCTION: is_admin()
-- Safely checks whether the currently signed-in user is an active admin.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND is_active = true
  );
$$;

-- ----------------------------------------------------------------------------
-- 3. STUDENTS TABLE (Master Departmental Registry)
-- Administrators upload or add student records here before students can activate.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  first_name TEXT NOT NULL,
  surname TEXT NOT NULL,
  other_names TEXT,
  matric_number TEXT NOT NULL UNIQUE CHECK (matric_number ~ '^260403010[0-9]{3}$'),
  department TEXT NOT NULL DEFAULT 'Civil & Construction Engineering',
  level INTEGER NOT NULL DEFAULT 100 CHECK (level IN (100, 200, 300, 400, 500)),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('PAID', 'UNPAID', 'PENDING', 'REJECTED')),
  activation_status TEXT NOT NULL DEFAULT 'NOT_ACTIVATED' CHECK (activation_status IN ('NOT_ACTIVATED', 'ACTIVATED', 'SUSPENDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_students_matric ON public.students (matric_number);
CREATE INDEX IF NOT EXISTS idx_students_payment ON public.students (payment_status);

-- ----------------------------------------------------------------------------
-- 4. ACTIVATION CODES TABLE (Hashed single-use activation & recovery codes)
-- Plaintext codes are NEVER stored in the database.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activation_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  code_type TEXT NOT NULL DEFAULT 'ACTIVATION' CHECK (code_type IN ('ACTIVATION', 'RECOVERY')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activation_codes_student ON public.activation_codes (student_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_activation_codes_hash ON public.activation_codes (code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_activation_codes_one_active
  ON public.activation_codes (student_id, code_type)
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 5. PORTAL SETTINGS TABLE
-- Stores configurable departmental settings such as initial class dues (₦500).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.portal_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  portal_name TEXT NOT NULL DEFAULT 'LASUSTECH CCE Student Portal',
  department_name TEXT NOT NULL DEFAULT 'Civil & Construction Engineering',
  active_level INTEGER NOT NULL DEFAULT 100,
  class_dues_amount_ngn INTEGER NOT NULL DEFAULT 500 CHECK (class_dues_amount_ngn >= 0),
  support_email TEXT NOT NULL DEFAULT 'cce100.support@example.edu.ng',
  support_office TEXT NOT NULL DEFAULT 'CCE 100-Level Class Representative Desk, Engineering Complex',
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.portal_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 6. PAYMENTS TABLE (Manual Administrator-Confirmed Class Dues History)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  amount_ngn INTEGER NOT NULL CHECK (amount_ngn >= 0),
  payment_date DATE NOT NULL,
  receipt_reference TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('APPROVED', 'REJECTED')),
  notes TEXT,
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_student ON public.payments (student_id);

-- ----------------------------------------------------------------------------
-- 7. COURSES TABLE (100-Level Civil & Construction Engineering Courses)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_code TEXT NOT NULL UNIQUE,
  course_title TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 100,
  semester TEXT NOT NULL DEFAULT 'First Semester',
  units INTEGER NOT NULL DEFAULT 2,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.courses (course_code, course_title, level, semester, units, description)
VALUES
  ('CEE 101', 'Introduction to Civil Engineering', 100, 'First Semester', 2, 'Foundations of civil, structural, geotechnical, and construction engineering practice.'),
  ('PHY 107', 'Physics Practical', 100, 'First Semester', 1, 'Laboratory measurements, mechanics, optics, and experimental error analysis.'),
  ('COS 101', 'Computer Studies', 100, 'First Semester', 3, 'Computing fundamentals, problem solving, and engineering productivity tools.'),
  ('MTH 101', 'Mathematics', 100, 'First Semester', 3, 'Algebra, trigonometry, calculus foundations, and engineering problem sets.')
ON CONFLICT (course_code) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 8. ANNOUNCEMENTS & READ RECEIPTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (
    category IN ('general', 'urgent', 'academic', 'practical', 'timetable', 'administrative')
  ),
  is_public BOOLEAN NOT NULL DEFAULT false,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.announcement_reads (
  announcement_id UUID NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, user_id)
);

-- ----------------------------------------------------------------------------
-- 9. COURSE MATERIALS TABLE (Lecture Notes, Handouts, Past Questions)
-- Files live in private Supabase Storage buckets; paths are stored here.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.course_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  material_type TEXT NOT NULL DEFAULT 'note' CHECK (material_type IN ('note', 'handout', 'past_question')),
  storage_bucket TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 10. TIMETABLES TABLE (Lectures & Practical Schedules)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.timetables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_type TEXT NOT NULL CHECK (schedule_type IN ('lecture', 'practical')),
  course_code TEXT NOT NULL,
  course_title TEXT NOT NULL,
  lecturer_name TEXT NOT NULL,
  venue TEXT NOT NULL,
  day_of_week TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  specific_date DATE,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 11. MEDIA ITEMS TABLE (Pictures, Posters, Videos)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.media_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'departmental',
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'poster', 'video')),
  storage_bucket TEXT NOT NULL DEFAULT 'student-media',
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 12. AUDIT LOGS TABLE (Tracks sensitive administrator actions)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);

-- ============================================================================
-- ENABLE ROW LEVEL SECURITY (RLS) ON EVERY TABLE
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activation_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Helper function: verifies the signed-in user is an approved, activated student
CREATE OR REPLACE FUNCTION public.is_activated_student()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.students s
    JOIN public.profiles p ON p.id = s.user_id
    WHERE s.user_id = auth.uid()
      AND p.is_active = true
      AND s.payment_status = 'PAID'
      AND s.activation_status = 'ACTIVATED'
  );
$$;

-- PROFILES policies
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile"
  ON public.profiles FOR SELECT
  USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage profiles" ON public.profiles;
CREATE POLICY "Admins manage profiles"
  ON public.profiles FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- STUDENTS policies (students can ONLY read their own row; never modify payment or other records)
DROP POLICY IF EXISTS "Students read own record" ON public.students;
CREATE POLICY "Students read own record"
  ON public.students FOR SELECT
  USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage students" ON public.students;
CREATE POLICY "Admins manage students"
  ON public.students FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ACTIVATION CODES policies (Admins only; never exposed to students/public)
DROP POLICY IF EXISTS "Admins manage activation codes" ON public.activation_codes;
CREATE POLICY "Admins manage activation codes"
  ON public.activation_codes FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- PORTAL SETTINGS policies (Public can read safe info; Admins can update)
DROP POLICY IF EXISTS "Public read portal settings" ON public.portal_settings;
CREATE POLICY "Public read portal settings"
  ON public.portal_settings FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Admins update portal settings" ON public.portal_settings;
CREATE POLICY "Admins update portal settings"
  ON public.portal_settings FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- PAYMENTS policies (Students can read their own payment history; only Admins write)
DROP POLICY IF EXISTS "Students view own payments" ON public.payments;
CREATE POLICY "Students view own payments"
  ON public.payments FOR SELECT
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = payments.student_id AND s.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins manage payments" ON public.payments;
CREATE POLICY "Admins manage payments"
  ON public.payments FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- COURSES policies
DROP POLICY IF EXISTS "Authenticated users read courses" ON public.courses;
CREATE POLICY "Authenticated users read courses"
  ON public.courses FOR SELECT
  USING (public.is_activated_student() OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage courses" ON public.courses;
CREATE POLICY "Admins manage courses"
  ON public.courses FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ANNOUNCEMENTS policies
DROP POLICY IF EXISTS "Public read public announcements" ON public.announcements;
CREATE POLICY "Public read public announcements"
  ON public.announcements FOR SELECT
  USING (
    (is_public = true AND published_at <= now())
    OR (public.is_activated_student() AND published_at <= now())
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "Admins manage announcements" ON public.announcements;
CREATE POLICY "Admins manage announcements"
  ON public.announcements FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ANNOUNCEMENT READS policies
DROP POLICY IF EXISTS "Students manage own read status" ON public.announcement_reads;
CREATE POLICY "Students manage own read status"
  ON public.announcement_reads FOR ALL
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- COURSE MATERIALS policies (Protected: only activated paid students & admins)
DROP POLICY IF EXISTS "Activated students read course materials" ON public.course_materials;
CREATE POLICY "Activated students read course materials"
  ON public.course_materials FOR SELECT
  USING (public.is_activated_student() OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage course materials" ON public.course_materials;
CREATE POLICY "Admins manage course materials"
  ON public.course_materials FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- TIMETABLES policies
DROP POLICY IF EXISTS "Activated students read timetables" ON public.timetables;
CREATE POLICY "Activated students read timetables"
  ON public.timetables FOR SELECT
  USING (public.is_activated_student() OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage timetables" ON public.timetables;
CREATE POLICY "Admins manage timetables"
  ON public.timetables FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- MEDIA ITEMS policies
DROP POLICY IF EXISTS "Activated students read media" ON public.media_items;
CREATE POLICY "Activated students read media"
  ON public.media_items FOR SELECT
  USING (public.is_activated_student() OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage media" ON public.media_items;
CREATE POLICY "Admins manage media"
  ON public.media_items FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- AUDIT LOGS policies (Admins only)
DROP POLICY IF EXISTS "Admins read audit logs" ON public.audit_logs;
CREATE POLICY "Admins read audit logs"
  ON public.audit_logs FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins insert audit logs" ON public.audit_logs;
CREATE POLICY "Admins insert audit logs"
  ON public.audit_logs FOR INSERT
  WITH CHECK (public.is_admin());

-- ============================================================================
-- STORAGE BUCKETS (Private by default — accessed via backend signed URLs)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('course-materials', 'course-materials', false),
  ('past-questions', 'past-questions', false),
  ('student-media', 'student-media', false),
  ('announcement-attachments', 'announcement-attachments', false)
ON CONFLICT (id) DO NOTHING;

-- Seed one initial public announcement so the homepage has a live departmental notice
INSERT INTO public.announcements (title, body, category, is_public, is_pinned)
SELECT
  '100 Level Portal Orientation & Activation Notice',
  'Welcome to the LASUSTECH Civil & Construction Engineering 100 Level student portal. Students whose class dues have been confirmed by the class administration can collect their private single-use activation code to activate portal access.',
  'general',
  true,
  true
WHERE NOT EXISTS (SELECT 1 FROM public.announcements);
