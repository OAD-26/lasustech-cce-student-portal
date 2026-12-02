-- ============================================================================
-- LASUSTECH CCE Student Portal — Activation Code Uniqueness Migration
-- Run this only if you already executed 001_initial_schema.sql earlier.
-- Safe to re-run (uses IF NOT EXISTS).
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_activation_codes_hash
  ON public.activation_codes (code_hash);

CREATE UNIQUE INDEX IF NOT EXISTS idx_activation_codes_one_active
  ON public.activation_codes (student_id, code_type)
  WHERE used_at IS NULL AND revoked_at IS NULL;
