-- ============================================================================
-- LASUSTECH CCE Student Portal — Matriculation Format & Admin Auth Migration
-- Run this if you already ran 001_initial_schema.sql earlier.
-- Preserves existing records while adding new columns and checks.
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS admin_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS other_names TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'students_matric_format_check'
  ) THEN
    ALTER TABLE public.students
      ADD CONSTRAINT students_matric_format_check
      CHECK (matric_number ~ '^260403010[0-9]{3}$') NOT VALID;
  END IF;
END $$;
