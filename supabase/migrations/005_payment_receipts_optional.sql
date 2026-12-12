-- ============================================================================
-- LASUSTECH CCE Student Portal — Optional Payment Receipt Media & Transaction ID
-- Safe to re-run in Supabase Dashboard -> SQL Editor.
-- Preserves all existing payments and student records.
-- ============================================================================

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS receipt_bucket TEXT,
  ADD COLUMN IF NOT EXISTS receipt_path TEXT,
  ADD COLUMN IF NOT EXISTS receipt_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS receipt_file_name TEXT;

-- Ensure private payment receipts storage bucket exists (admin-only signed reads)
INSERT INTO storage.buckets (id, name, public)
VALUES ('payment-receipts', 'payment-receipts', false)
ON CONFLICT (id) DO NOTHING;

-- Ensure private bucket for payment receipts exists
INSERT INTO storage.buckets (id, name, public)
VALUES ('payment-receipts', 'payment-receipts', false)
ON CONFLICT (id) DO NOTHING;
