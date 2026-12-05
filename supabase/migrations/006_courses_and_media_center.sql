-- ============================================================================
-- LASUSTECH CCE Student Portal — 100-Level Course Catalog & Media Centre Upgrade
-- Safe to re-run in Supabase Dashboard -> SQL Editor.
-- Preserves all existing courses, materials, media items, and student records.
-- ============================================================================

-- 1. Seed 100-Level CCE & COET courses (editable by Admin anytime)
INSERT INTO public.courses (course_code, course_title, level, semester, units, description)
VALUES
  ('CEE 101', 'Introduction to Civil Engineering', 100, 'First Semester', 2, 'Foundations of civil, structural, geotechnical, and construction engineering practice.'),
  ('PHY 107', 'General Physics Practical I', 100, 'First Semester', 1, 'Practical physics laboratory experiments, mechanics, measurements, and error analysis.'),
  ('CHM 107', 'General Chemistry Practical I', 100, 'First Semester', 1, 'Practical laboratory chemistry, titrations, qualitative analysis, and safety.'),
  ('COS 101', 'Introduction to Computing Sciences', 100, 'First Semester', 3, 'Computing fundamentals, problem solving, and engineering productivity tools.'),
  ('MTH 101', 'Elementary Mathematics I (Algebra & Trigonometry)', 100, 'First Semester', 3, 'Algebra, trigonometry, complex numbers, and engineering foundations.'),
  ('MTH 103', 'Elementary Mathematics III (Vectors, Geometry & Dynamics)', 100, 'First Semester', 2, 'Vectors, coordinate geometry, kinematics, and mechanics fundamentals.'),
  ('PHY 101', 'General Physics I (Mechanics, Thermal Physics & Waves)', 100, 'First Semester', 2, 'Kinematics, dynamics, work, energy, gravitation, and properties of matter.'),
  ('PHY 103', 'General Physics III (Behaviour of Matter)', 100, 'First Semester', 2, 'Heat, thermodynamics, elasticity, fluid mechanics, and kinetic theory.'),
  ('COS 107', 'Computing Practical I', 100, 'First Semester', 1, 'Hands-on computing laboratory exercises and programming fundamentals.'),
  ('YOR 101', 'Use of Yoruba / Yoruba Language I', 100, 'First Semester', 2, 'Foundational Yoruba communication and cultural studies.'),
  ('GET 101', 'Engineer in Society', 100, 'First Semester', 1, 'Engineering ethics, professional responsibility, history, and role of engineers in society.'),
  ('GST 111', 'Communication in English I', 100, 'First Semester', 2, 'Academic writing, comprehension, technical reporting, and grammar.')
ON CONFLICT (course_code) DO NOTHING;

-- 2. Enhance public.media_items for Departmental Media Centre visibility controls
ALTER TABLE public.media_items
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS file_name TEXT,
  ADD COLUMN IF NOT EXISTS external_media_url TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Update RLS policy so public-marked Departmental Media Centre items are also readable publicly,
-- while student-only items remain restricted to activated paid students and admins.
DROP POLICY IF EXISTS "Activated students read media" ON public.media_items;
CREATE POLICY "Activated students read media"
  ON public.media_items FOR SELECT
  USING (
    (is_public = true AND category NOT LIKE 'payment:%')
    OR public.is_activated_student()
    OR public.is_admin()
  );

-- Ensure all private buckets exist
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('course-materials', 'course-materials', false),
  ('past-questions', 'past-questions', false),
  ('student-media', 'student-media', false)
ON CONFLICT (id) DO NOTHING;
