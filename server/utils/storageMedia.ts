import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export type AllowedMediaBucket =
  | 'announcement-attachments'
  | 'student-media'
  | 'payment-receipts'
  | 'course-materials'
  | 'past-questions';

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
]);

export const ALLOWED_COURSE_DOC_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024; // 25 MB

export function isAllowedBucket(bucket: unknown): bucket is AllowedMediaBucket {
  return (
    bucket === 'announcement-attachments' ||
    bucket === 'student-media' ||
    bucket === 'payment-receipts' ||
    bucket === 'course-materials' ||
    bucket === 'past-questions'
  );
}

export function classifyMimeType(
  mimeType: string,
  bucket: AllowedMediaBucket,
): { valid: boolean; kind: 'image' | 'video' | 'document' | null; maxBytes: number; reason?: string } {
  const cleanMime = mimeType.trim().toLowerCase().split(';')[0];
  if (ALLOWED_IMAGE_MIME_TYPES.has(cleanMime)) {
    return { valid: true, kind: 'image', maxBytes: MAX_IMAGE_BYTES };
  }
  if (
    (bucket === 'announcement-attachments' || bucket === 'student-media') &&
    ALLOWED_VIDEO_MIME_TYPES.has(cleanMime)
  ) {
    return { valid: true, kind: 'video', maxBytes: MAX_VIDEO_BYTES };
  }
  if ((bucket === 'student-media' || bucket === 'payment-receipts') && ALLOWED_DOCUMENT_MIME_TYPES.has(cleanMime)) {
    return { valid: true, kind: 'document', maxBytes: MAX_DOCUMENT_BYTES };
  }
  if ((bucket === 'course-materials' || bucket === 'past-questions') && ALLOWED_COURSE_DOC_MIME_TYPES.has(cleanMime)) {
    return { valid: true, kind: 'document', maxBytes: MAX_DOCUMENT_BYTES };
  }
  return {
    valid: false,
    kind: null,
    maxBytes: 0,
    reason:
      bucket === 'announcement-attachments'
        ? 'Announcements support JPG, PNG, WebP, GIF images and MP4, WebM, MOV videos.'
        : bucket === 'payment-receipts'
          ? 'Payment receipts support JPG, PNG, WebP, GIF images and PDF files.'
          : bucket === 'course-materials' || bucket === 'past-questions'
            ? 'Course materials & past questions support PDF, DOC/DOCX, PPT/PPTX slides, and JPG/PNG/WebP/GIF images.'
            : 'Departmental media and timetables support JPG, PNG, WebP, GIF images, PDFs, and MP4/WebM/MOV videos.',
  };
}

export function sanitizeUploadFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || 'attachment';
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || 'attachment';
}

export type StorageFolder =
  | 'announcements'
  | 'timetables'
  | 'receipts'
  | 'materials'
  | 'past-questions'
  | 'media-center';

export function buildStorageObjectPath(folder: StorageFolder, fileName: string): string {
  const safeName = sanitizeUploadFileName(fileName);
  const stamp = Date.now();
  const nonce = crypto.randomBytes(6).toString('hex');
  return `${folder}/${stamp}-${nonce}-${safeName}`;
}

export function isValidStoragePath(storagePath: string): boolean {
  if (!storagePath || storagePath.length > 300) return false;
  if (storagePath.includes('..') || storagePath.startsWith('/')) return false;
  return /^(announcements|timetables|receipts|materials|past-questions|media-center)\/[A-Za-z0-9._-]+$/.test(
    storagePath,
  );
}

export function sanitizeExternalHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.length > 1000) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function ensurePrivateBucket(
  supabase: SupabaseClient,
  bucket: AllowedMediaBucket,
): Promise<boolean> {
  const { data: existing, error: getErr } = await supabase.storage.getBucket(bucket);
  if (existing && !getErr) {
    return true;
  }
  const { error: createErr } = await supabase.storage.createBucket(bucket, {
    public: false,
    fileSizeLimit: MAX_VIDEO_BYTES,
  });
  if (createErr) {
    const msg = (createErr.message || '').toLowerCase();
    return msg.includes('already exists') || msg.includes('duplicate');
  }
  return true;
}

export async function createSignedReadUrl(
  supabase: SupabaseClient,
  bucket: string | null | undefined,
  storagePath: string | null | undefined,
  expiresInSeconds = 3600,
): Promise<string | null> {
  if (!bucket || !storagePath || bucket === 'external-url' || bucket === 'timetable-record') {
    return null;
  }
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (error || !data?.signedUrl) {
    return null;
  }
  return data.signedUrl;
}

export function isSchemaUpgradeMissingError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = error.code || '';
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    code === '23514' ||
    msg.includes('column') && msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('timetables_schedule_type_check')
  );
}
