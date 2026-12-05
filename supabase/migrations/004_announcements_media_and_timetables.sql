-- ============================================================================
-- LASUSTECH CCE Student Portal — Announcement Media & Timetables/Notices Migration
-- Safe to re-run in Supabase Dashboard -> SQL Editor.
-- Preserves all existing records while adding image/video support for
-- announcements and expanded university timetables / lecturer notices.
-- ============================================================================

-- 1. Add image/video attachment support to public.announcements
ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS media_bucket TEXT,
  ADD COLUMN IF NOT EXISTS media_path TEXT,
  ADD COLUMN IF NOT EXISTS media_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS media_file_name TEXT,
  ADD COLUMN IF NOT EXISTS external_media_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'announcements_media_type_check'
  ) THEN
    ALTER TABLE public.announcements
      ADD CONSTRAINT announcements_media_type_check
      CHECK (media_type IN ('none', 'image', 'video'));
  END IF;
END $$;

-- 2. Expand public.timetables to support university timetables, exams & lecturer notices
ALTER TABLE public.timetables
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS attachment_bucket TEXT,
  ADD COLUMN IF NOT EXISTS attachment_path TEXT,
  ADD COLUMN IF NOT EXISTS attachment_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS attachment_file_name TEXT;

ALTER TABLE public.timetables
  DROP CONSTRAINT IF EXISTS timetables_schedule_type_check;

ALTER TABLE public.timetables
  ADD CONSTRAINT timetables_schedule_type_check
  CHECK (
    schedule_type IN (
      'lecture',
      'practical',
      'university_timetable',
      'exam',
      'lecturer_notice'
    )
  );

-- Update RLS policy so public-marked timetables/notices can be read alongside activated students
DROP POLICY IF EXISTS "Activated students read timetables" ON public.timetables;
CREATE POLICY "Activated students read timetables"
  ON public.timetables FOR SELECT
  USING (is_public = true OR public.is_activated_student() OR public.is_admin());

-- Ensure private storage buckets exist
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('announcement-attachments', 'announcement-attachments', false),
  ('student-media', 'student-media', false)
ON CONFLICT (id) DO NOTHING;
