import { Router, type Response } from 'express';
import multer from 'multer';
import { getSupabaseAdmin } from '../config/supabase.ts';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import {
  checkMediaSchemaUpgraded,
  fetchAnnouncementsWithMedia,
  fetchTimetableNotices,
  type AnnouncementCategory,
  type TimetableScheduleType,
} from '../utils/contentStore.ts';
import {
  getRequestId,
  logError,
  logWarn,
  writeDetailedAuditLog,
} from '../utils/logger.ts';
import {
  buildStorageObjectPath,
  classifyMimeType,
  ensurePrivateBucket,
  isAllowedBucket,
  isSchemaUpgradeMissingError,
  isValidStoragePath,
  sanitizeExternalHttpUrl,
  sanitizeUploadFileName,
} from '../utils/storageMedia.ts';

const router = Router();

const VALID_ANNOUNCEMENT_CATEGORIES = new Set<AnnouncementCategory>([
  'general',
  'urgent',
  'academic',
  'practical',
  'timetable',
  'administrative',
]);

const VALID_SCHEDULE_TYPES = new Set<TimetableScheduleType>([
  'lecture',
  'practical',
  'university_timetable',
  'exam',
  'lecturer_notice',
]);

const uploadFallback = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 4 * 1024 * 1024, // 4 MB fallback limit (safe inside Vercel serverless)
  },
});

async function removeStorageObjectQuietly(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  bucket: string | null | undefined,
  storagePath: string | null | undefined,
) {
  if (!bucket || !storagePath || bucket === 'external-url' || bucket === 'timetable-record') return;
  try {
    await supabase.storage.from(bucket).remove([storagePath]);
  } catch {
    // Non-fatal cleanup
  }
}

// ----------------------------------------------------------------------------
// 1. MEDIA UPLOAD URL (Signed direct upload for large videos/images/PDFs)
//    + Fallback multipart upload for <= 4 MB files
// ----------------------------------------------------------------------------
router.post('/media/upload-url', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const { bucket, fileName, mimeType, fileSizeBytes } = req.body || {};

  if (!isAllowedBucket(bucket)) {
    res.status(400).json({ error: 'Invalid upload storage bucket.', requestId });
    return;
  }

  if (typeof fileName !== 'string' || !fileName.trim() || typeof mimeType !== 'string' || !mimeType.trim()) {
    res.status(400).json({ error: 'File name and MIME type are required.', requestId });
    return;
  }

  const check = classifyMimeType(mimeType, bucket);
  if (!check.valid || !check.kind) {
    res.status(400).json({ error: check.reason || 'Unsupported file type.', requestId });
    return;
  }

  const sizeNum = Number(fileSizeBytes || 0);
  if (Number.isFinite(sizeNum) && sizeNum > check.maxBytes) {
    const maxMb = Math.round(check.maxBytes / (1024 * 1024));
    res.status(400).json({
      error: `File exceeds maximum allowed size of ${maxMb} MB for ${check.kind} attachments.`,
      requestId,
    });
    return;
  }

  try {
    const bucketOk = await ensurePrivateBucket(supabase, bucket);
    if (!bucketOk) {
      res.status(500).json({ error: 'Storage bucket could not be prepared.', requestId });
      return;
    }

    const folder =
      bucket === 'announcement-attachments'
        ? 'announcements'
        : bucket === 'payment-receipts'
          ? 'receipts'
          : 'timetables';
    const storagePath = buildStorageObjectPath(folder, fileName);

    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUploadUrl(storagePath);

    if (error || !data) {
      logError('admin-media-upload-url', 'SIGNED_UPLOAD_URL_FAILED', error, {
        requestId,
        bucket,
        mimeType,
      });
      res.status(500).json({
        error: error?.message || 'Unable to generate signed upload URL.',
        requestId,
      });
      return;
    }

    res.json({
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path || storagePath,
      bucket,
      mimeType: mimeType.trim().toLowerCase().split(';')[0],
      fileName: sanitizeUploadFileName(fileName),
      mediaKind: check.kind,
      requestId,
    });
  } catch (err) {
    logError('admin-media-upload-url', 'UNEXPECTED_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error preparing media upload.', requestId });
  }
});

router.post(
  '/media/upload',
  (req: AuthenticatedRequest, res: Response, next) => {
    uploadFallback.single('file')(req, res, (err) => {
      if (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'File upload failed (max 4 MB via direct server fallback).',
          requestId: getRequestId(req),
        });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const requestId = getRequestId(req);
    const supabase = getSupabaseAdmin();
    if (!supabase || !req.authUser) {
      res.status(500).json({ error: 'Database is not connected.', requestId });
      return;
    }

    const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
    const bucket = req.body?.bucket;
    if (!file) {
      res.status(400).json({ error: 'Please select a file to upload.', requestId });
      return;
    }

    if (!isAllowedBucket(bucket)) {
      res.status(400).json({ error: 'Invalid upload storage bucket.', requestId });
      return;
    }

    const check = classifyMimeType(file.mimetype, bucket);
    if (!check.valid || !check.kind) {
      res.status(400).json({ error: check.reason || 'Unsupported file type.', requestId });
      return;
    }

    try {
      const bucketOk = await ensurePrivateBucket(supabase, bucket);
      if (!bucketOk) {
        res.status(500).json({ error: 'Storage bucket could not be prepared.', requestId });
        return;
      }

      const folder =
        bucket === 'announcement-attachments'
          ? 'announcements'
          : bucket === 'payment-receipts'
            ? 'receipts'
            : 'timetables';
      const storagePath = buildStorageObjectPath(folder, file.originalname);
      const cleanMime = file.mimetype.trim().toLowerCase().split(';')[0];

      const { error } = await supabase.storage
        .from(bucket)
        .upload(storagePath, file.buffer, {
          contentType: cleanMime,
          upsert: false,
        });

      if (error) {
        logError('admin-media-upload', 'STORAGE_UPLOAD_FAILED', error, {
          requestId,
          bucket,
          mimeType: cleanMime,
        });
        res.status(500).json({ error: error.message || 'Storage upload failed.', requestId });
        return;
      }

      res.status(201).json({
        bucket,
        path: storagePath,
        mimeType: cleanMime,
        fileName: sanitizeUploadFileName(file.originalname),
        mediaKind: check.kind,
        requestId,
      });
    } catch (err) {
      logError('admin-media-upload', 'UNEXPECTED_EXCEPTION', err, { requestId });
      res.status(500).json({ error: 'Unexpected error uploading media file.', requestId });
    }
  },
);

// ----------------------------------------------------------------------------
// 2. ANNOUNCEMENTS CRUD (Public & Internal, Image/Video supported)
// ----------------------------------------------------------------------------
router.get('/announcements', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const [result, schemaUpgraded] = await Promise.all([
      fetchAnnouncementsWithMedia(supabase, { publicOnly: false, onlyPublished: false, limit: 100 }),
      checkMediaSchemaUpgraded(supabase),
    ]);

    if (result.error) {
      logError('admin-announcements', 'LIST_FAILED', result.error, { requestId });
      res.status(500).json({ error: 'Unable to load announcements.', requestId });
      return;
    }

    res.json({
      announcements: result.items,
      schemaUpgraded,
      requestId,
    });
  } catch (err) {
    logError('admin-announcements', 'LIST_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error loading announcements.', requestId });
  }
});

router.post('/announcements', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const {
    title,
    body,
    category,
    isPublic,
    isPinned,
    mediaType,
    mediaBucket,
    mediaPath,
    mediaMimeType,
    mediaFileName,
    externalMediaUrl,
  } = req.body || {};

  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
    res.status(400).json({ error: 'Announcement title and message body are required.', requestId });
    return;
  }

  const cleanTitle = title.trim();
  const cleanBody = body.trim();
  const cleanCategory: AnnouncementCategory = VALID_ANNOUNCEMENT_CATEGORIES.has(category)
    ? category
    : 'general';
  const cleanIsPublic = isPublic !== false; // default true for public announcements manager
  const cleanIsPinned = isPinned === true;

  let cleanMediaType: 'none' | 'image' | 'video' =
    mediaType === 'image' || mediaType === 'video' ? mediaType : 'none';
  let cleanBucket: string | null = null;
  let cleanPath: string | null = null;
  let cleanMime: string | null = null;
  let cleanFileName: string | null = null;
  let cleanExternalUrl: string | null = null;

  if (typeof mediaBucket === 'string' && typeof mediaPath === 'string' && mediaPath.trim()) {
    if (!isAllowedBucket(mediaBucket) || !isValidStoragePath(mediaPath.trim())) {
      res.status(400).json({ error: 'Invalid media attachment reference.', requestId });
      return;
    }
    cleanBucket = mediaBucket;
    cleanPath = mediaPath.trim();
    cleanMime = typeof mediaMimeType === 'string' ? mediaMimeType.trim() : null;
    cleanFileName = typeof mediaFileName === 'string' ? sanitizeUploadFileName(mediaFileName) : null;
    if (cleanMediaType === 'none') {
      cleanMediaType = cleanMime?.startsWith('video/') ? 'video' : 'image';
    }
  } else if (typeof externalMediaUrl === 'string' && externalMediaUrl.trim()) {
    const safeUrl = sanitizeExternalHttpUrl(externalMediaUrl);
    if (!safeUrl) {
      res.status(400).json({
        error: 'External media link must be a valid public https:// or http:// URL.',
        requestId,
      });
      return;
    }
    cleanExternalUrl = safeUrl;
    if (cleanMediaType === 'none') {
      const lower = safeUrl.toLowerCase();
      cleanMediaType =
        lower.includes('youtube.com') ||
        lower.includes('youtu.be') ||
        lower.includes('vimeo.com') ||
        /\.(mp4|webm|mov)(\?|$)/.test(lower)
          ? 'video'
          : 'image';
    }
  } else {
    cleanMediaType = 'none';
  }

  try {
    let insertedRow: { id: string } | null = null;
    let usedCompanionFallback = false;

    const fullInsert = await supabase
      .from('announcements')
      .insert({
        title: cleanTitle,
        body: cleanBody,
        category: cleanCategory,
        is_public: cleanIsPublic,
        is_pinned: cleanIsPinned,
        published_at: new Date().toISOString(),
        created_by: req.authUser.id,
        media_type: cleanMediaType,
        media_bucket: cleanBucket,
        media_path: cleanPath,
        media_mime_type: cleanMime,
        media_file_name: cleanFileName,
        external_media_url: cleanExternalUrl,
      })
      .select('id')
      .single();

    if (fullInsert.error && isSchemaUpgradeMissingError(fullInsert.error)) {
      usedCompanionFallback = true;
      const baseInsert = await supabase
        .from('announcements')
        .insert({
          title: cleanTitle,
          body: cleanBody,
          category: cleanCategory,
          is_public: cleanIsPublic,
          is_pinned: cleanIsPinned,
          published_at: new Date().toISOString(),
          created_by: req.authUser.id,
        })
        .select('id')
        .single();

      if (baseInsert.error || !baseInsert.data) {
        logError('admin-announcements', 'BASE_INSERT_FAILED', baseInsert.error, { requestId });
        res.status(400).json({ error: baseInsert.error?.message || 'Unable to publish announcement.', requestId });
        return;
      }
      insertedRow = baseInsert.data;

      if (cleanMediaType !== 'none' && (cleanPath || cleanExternalUrl)) {
        const { error: mediaErr } = await supabase.from('media_items').insert({
          title: cleanFileName || cleanTitle,
          description: cleanTitle,
          category: `announcement:${insertedRow.id}`,
          media_type: cleanMediaType === 'video' ? 'video' : 'image',
          storage_bucket: cleanBucket || 'external-url',
          storage_path: cleanPath || cleanExternalUrl || '',
          mime_type: cleanMime || (cleanMediaType === 'video' ? 'video/mp4' : 'image/jpeg'),
          uploaded_by: req.authUser.id,
        });
        if (mediaErr) {
          logWarn('admin-announcements', 'COMPANION_MEDIA_INSERT_FAILED', {
            requestId,
            announcementId: insertedRow.id,
            error: mediaErr.message,
          });
        }
      }
    } else if (fullInsert.error || !fullInsert.data) {
      logError('admin-announcements', 'INSERT_FAILED', fullInsert.error, { requestId });
      res.status(400).json({ error: fullInsert.error?.message || 'Unable to publish announcement.', requestId });
      return;
    } else {
      insertedRow = fullInsert.data;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ANNOUNCEMENT_PUBLISHED',
      targetType: 'announcement',
      targetId: insertedRow.id,
      outcome: 'SUCCESS',
      summary: `Published ${cleanIsPublic ? 'public' : 'student-only'} announcement "${cleanTitle}"${cleanMediaType !== 'none' ? ` with ${cleanMediaType} media` : ''}.`,
      details: {
        title: cleanTitle,
        category: cleanCategory,
        is_public: cleanIsPublic,
        is_pinned: cleanIsPinned,
        media_type: cleanMediaType,
        usedCompanionFallback,
      },
    });

    const refreshed = await fetchAnnouncementsWithMedia(supabase, {
      publicOnly: false,
      onlyPublished: false,
      limit: 100,
    });
    const created = refreshed.items.find((a) => a.id === insertedRow?.id) || null;

    res.status(201).json({ announcement: created, requestId });
  } catch (err) {
    logError('admin-announcements', 'CREATE_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error publishing announcement.', requestId });
  }
});

router.patch('/announcements/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const announcementId = req.params.id;
  const {
    title,
    body,
    category,
    isPublic,
    isPinned,
    clearMedia,
    mediaType,
    mediaBucket,
    mediaPath,
    mediaMimeType,
    mediaFileName,
    externalMediaUrl,
  } = req.body || {};

  try {
    const { items } = await fetchAnnouncementsWithMedia(supabase, {
      publicOnly: false,
      onlyPublished: false,
      limit: 200,
    });
    const existing = items.find((a) => a.id === announcementId);
    if (!existing) {
      res.status(404).json({ error: 'Announcement not found.', requestId });
      return;
    }

    const baseUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof title === 'string' && title.trim()) baseUpdates.title = title.trim();
    if (typeof body === 'string' && body.trim()) baseUpdates.body = body.trim();
    if (VALID_ANNOUNCEMENT_CATEGORIES.has(category)) baseUpdates.category = category;
    if (typeof isPublic === 'boolean') baseUpdates.is_public = isPublic;
    if (typeof isPinned === 'boolean') baseUpdates.is_pinned = isPinned;

    const mediaUpdates: Record<string, unknown> = {};
    let mediaUpdated = false;
    let newCompanionPayload: {
      mediaType: 'image' | 'video';
      bucket: string;
      path: string;
      mime: string;
      fileName: string;
    } | null = null;

    if (clearMedia === true) {
      mediaUpdated = true;
      mediaUpdates.media_type = 'none';
      mediaUpdates.media_bucket = null;
      mediaUpdates.media_path = null;
      mediaUpdates.media_mime_type = null;
      mediaUpdates.media_file_name = null;
      mediaUpdates.external_media_url = null;
      await removeStorageObjectQuietly(supabase, existing.media_bucket, existing.media_path);
      await supabase.from('media_items').delete().eq('category', `announcement:${announcementId}`);
    } else if (typeof mediaBucket === 'string' && typeof mediaPath === 'string' && mediaPath.trim()) {
      if (!isAllowedBucket(mediaBucket) || !isValidStoragePath(mediaPath.trim())) {
        res.status(400).json({ error: 'Invalid media attachment reference.', requestId });
        return;
      }
      mediaUpdated = true;
      const cleanMime = typeof mediaMimeType === 'string' ? mediaMimeType.trim() : 'image/jpeg';
      const resolvedKind: 'image' | 'video' =
        mediaType === 'video' || cleanMime.startsWith('video/') ? 'video' : 'image';
      const cleanName =
        typeof mediaFileName === 'string' ? sanitizeUploadFileName(mediaFileName) : existing.title;

      if (existing.media_path && existing.media_path !== mediaPath.trim()) {
        await removeStorageObjectQuietly(supabase, existing.media_bucket, existing.media_path);
      }

      mediaUpdates.media_type = resolvedKind;
      mediaUpdates.media_bucket = mediaBucket;
      mediaUpdates.media_path = mediaPath.trim();
      mediaUpdates.media_mime_type = cleanMime;
      mediaUpdates.media_file_name = cleanName;
      mediaUpdates.external_media_url = null;

      newCompanionPayload = {
        mediaType: resolvedKind,
        bucket: mediaBucket,
        path: mediaPath.trim(),
        mime: cleanMime,
        fileName: cleanName,
      };
    } else if (typeof externalMediaUrl === 'string' && externalMediaUrl.trim()) {
      const safeUrl = sanitizeExternalHttpUrl(externalMediaUrl);
      if (!safeUrl) {
        res.status(400).json({ error: 'External media URL must be a valid https:// or http:// link.', requestId });
        return;
      }
      mediaUpdated = true;
      const lower = safeUrl.toLowerCase();
      const resolvedKind: 'image' | 'video' =
        mediaType === 'video' ||
        lower.includes('youtube.com') ||
        lower.includes('youtu.be') ||
        lower.includes('vimeo.com') ||
        /\.(mp4|webm|mov)(\?|$)/.test(lower)
          ? 'video'
          : 'image';

      if (existing.media_path) {
        await removeStorageObjectQuietly(supabase, existing.media_bucket, existing.media_path);
      }

      mediaUpdates.media_type = resolvedKind;
      mediaUpdates.media_bucket = null;
      mediaUpdates.media_path = null;
      mediaUpdates.media_mime_type = null;
      mediaUpdates.media_file_name = null;
      mediaUpdates.external_media_url = safeUrl;

      newCompanionPayload = {
        mediaType: resolvedKind,
        bucket: 'external-url',
        path: safeUrl,
        mime: resolvedKind === 'video' ? 'video/mp4' : 'image/jpeg',
        fileName: typeof baseUpdates.title === 'string' ? baseUpdates.title : existing.title,
      };
    }

    const fullUpdate = await supabase
      .from('announcements')
      .update({ ...baseUpdates, ...mediaUpdates })
      .eq('id', announcementId)
      .select('id')
      .single();

    if (fullUpdate.error && isSchemaUpgradeMissingError(fullUpdate.error)) {
      const baseOnly = await supabase
        .from('announcements')
        .update(baseUpdates)
        .eq('id', announcementId)
        .select('id')
        .single();

      if (baseOnly.error) {
        res.status(400).json({ error: baseOnly.error.message || 'Unable to update announcement.', requestId });
        return;
      }

      if (mediaUpdated && newCompanionPayload) {
        await supabase.from('media_items').delete().eq('category', `announcement:${announcementId}`);
        await supabase.from('media_items').insert({
          title: newCompanionPayload.fileName,
          description: typeof baseUpdates.title === 'string' ? baseUpdates.title : existing.title,
          category: `announcement:${announcementId}`,
          media_type: newCompanionPayload.mediaType,
          storage_bucket: newCompanionPayload.bucket,
          storage_path: newCompanionPayload.path,
          mime_type: newCompanionPayload.mime,
          uploaded_by: req.authUser.id,
        });
      }
    } else if (fullUpdate.error) {
      res.status(400).json({ error: fullUpdate.error.message || 'Unable to update announcement.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ANNOUNCEMENT_UPDATED',
      targetType: 'announcement',
      targetId: announcementId,
      outcome: 'SUCCESS',
      summary: `Updated announcement "${typeof baseUpdates.title === 'string' ? baseUpdates.title : existing.title}".`,
      details: {
        is_public: typeof isPublic === 'boolean' ? isPublic : existing.is_public,
        is_pinned: typeof isPinned === 'boolean' ? isPinned : existing.is_pinned,
        mediaUpdated,
      },
    });

    const refreshed = await fetchAnnouncementsWithMedia(supabase, {
      publicOnly: false,
      onlyPublished: false,
      limit: 100,
    });
    const updated = refreshed.items.find((a) => a.id === announcementId) || null;
    res.json({ announcement: updated, requestId });
  } catch (err) {
    logError('admin-announcements', 'UPDATE_EXCEPTION', err, { requestId, announcementId });
    res.status(500).json({ error: 'Unexpected error updating announcement.', requestId });
  }
});

router.delete('/announcements/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const announcementId = req.params.id;
  try {
    const { items } = await fetchAnnouncementsWithMedia(supabase, {
      publicOnly: false,
      onlyPublished: false,
      limit: 200,
    });
    const existing = items.find((a) => a.id === announcementId);
    if (!existing) {
      res.status(404).json({ error: 'Announcement not found.', requestId });
      return;
    }

    await removeStorageObjectQuietly(supabase, existing.media_bucket, existing.media_path);
    await supabase.from('media_items').delete().eq('category', `announcement:${announcementId}`);
    const { error } = await supabase.from('announcements').delete().eq('id', announcementId);

    if (error) {
      logError('admin-announcements', 'DELETE_FAILED', error, { requestId, announcementId });
      res.status(400).json({ error: error.message || 'Unable to delete announcement.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'ANNOUNCEMENT_DELETED',
      targetType: 'announcement',
      targetId: announcementId,
      outcome: 'SUCCESS',
      summary: `Deleted announcement "${existing.title}".`,
      details: { title: existing.title, wasPublic: existing.is_public },
    });

    res.json({ deleted: true, requestId });
  } catch (err) {
    logError('admin-announcements', 'DELETE_EXCEPTION', err, { requestId, announcementId });
    res.status(500).json({ error: 'Unexpected error deleting announcement.', requestId });
  }
});

// ----------------------------------------------------------------------------
// 3. TIMETABLES, UNIVERSITY TIMETABLES & LECTURER NOTICES CRUD
// ----------------------------------------------------------------------------
router.get('/timetables', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const [result, schemaUpgraded] = await Promise.all([
      fetchTimetableNotices(supabase, { publicOnly: false, limit: 200 }),
      checkMediaSchemaUpgraded(supabase),
    ]);

    if (result.error) {
      logError('admin-timetables', 'LIST_FAILED', result.error, { requestId });
      res.status(500).json({ error: 'Unable to load timetables and lecturer notices.', requestId });
      return;
    }

    res.json({
      items: result.items,
      schemaUpgraded,
      requestId,
    });
  } catch (err) {
    logError('admin-timetables', 'LIST_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error loading timetables.', requestId });
  }
});

router.post('/timetables', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const {
    scheduleType,
    title,
    courseCode,
    courseTitle,
    lecturerName,
    venue,
    dayOfWeek,
    startTime,
    endTime,
    specificDate,
    notes,
    isPublic,
    attachmentBucket,
    attachmentPath,
    attachmentMimeType,
    attachmentFileName,
  } = req.body || {};

  const cleanType: TimetableScheduleType = VALID_SCHEDULE_TYPES.has(scheduleType)
    ? scheduleType
    : 'lecture';

  const cleanTitle = typeof title === 'string' && title.trim() ? title.trim() : null;
  const cleanCourseCode =
    typeof courseCode === 'string' && courseCode.trim()
      ? courseCode.trim().toUpperCase()
      : cleanType === 'university_timetable'
        ? 'UNIV'
        : 'NOTICE';
  const cleanCourseTitle =
    typeof courseTitle === 'string' && courseTitle.trim()
      ? courseTitle.trim()
      : cleanTitle || 'Departmental Academic Schedule';
  const cleanLecturer =
    typeof lecturerName === 'string' && lecturerName.trim()
      ? lecturerName.trim()
      : cleanType === 'university_timetable'
        ? 'University Academic Registry'
        : 'Class Administration';
  const cleanVenue =
    typeof venue === 'string' && venue.trim() ? venue.trim() : 'Engineering Complex / TBA';
  const cleanDay =
    typeof dayOfWeek === 'string' && dayOfWeek.trim()
      ? dayOfWeek.trim()
      : cleanType === 'lecturer_notice'
        ? 'Notice'
        : 'Monday';
  const cleanStart = typeof startTime === 'string' && startTime.trim() ? startTime.trim() : '—';
  const cleanEnd = typeof endTime === 'string' && endTime.trim() ? endTime.trim() : '—';
  const cleanDate =
    typeof specificDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(specificDate.trim())
      ? specificDate.trim()
      : null;
  const cleanNotes = typeof notes === 'string' && notes.trim() ? notes.trim() : null;
  const cleanIsPublic = isPublic === true;

  if (!cleanTitle && !cleanCourseTitle) {
    res.status(400).json({ error: 'Provide a title or course name for this timetable/notice.', requestId });
    return;
  }

  let cleanBucket: string | null = null;
  let cleanPath: string | null = null;
  let cleanMime: string | null = null;
  let cleanFileName: string | null = null;

  if (typeof attachmentBucket === 'string' && typeof attachmentPath === 'string' && attachmentPath.trim()) {
    if (!isAllowedBucket(attachmentBucket) || !isValidStoragePath(attachmentPath.trim())) {
      res.status(400).json({ error: 'Invalid timetable attachment reference.', requestId });
      return;
    }
    cleanBucket = attachmentBucket;
    cleanPath = attachmentPath.trim();
    cleanMime = typeof attachmentMimeType === 'string' ? attachmentMimeType.trim() : 'application/pdf';
    cleanFileName =
      typeof attachmentFileName === 'string' ? sanitizeUploadFileName(attachmentFileName) : 'attachment';
  }

  try {
    let createdId: string | null = null;
    let usedCompanionFallback = false;

    const fullInsert = await supabase
      .from('timetables')
      .insert({
        schedule_type: cleanType,
        title: cleanTitle,
        course_code: cleanCourseCode,
        course_title: cleanCourseTitle,
        lecturer_name: cleanLecturer,
        venue: cleanVenue,
        day_of_week: cleanDay,
        start_time: cleanStart,
        end_time: cleanEnd,
        specific_date: cleanDate,
        notes: cleanNotes,
        is_public: cleanIsPublic,
        attachment_bucket: cleanBucket,
        attachment_path: cleanPath,
        attachment_mime_type: cleanMime,
        attachment_file_name: cleanFileName,
        created_by: req.authUser.id,
      })
      .select('id')
      .single();

    if (fullInsert.error && isSchemaUpgradeMissingError(fullInsert.error)) {
      usedCompanionFallback = true;
      if (cleanType === 'lecture' || cleanType === 'practical') {
        const baseInsert = await supabase
          .from('timetables')
          .insert({
            schedule_type: cleanType,
            course_code: cleanCourseCode,
            course_title: cleanTitle ? `${cleanTitle} — ${cleanCourseTitle}` : cleanCourseTitle,
            lecturer_name: cleanLecturer,
            venue: cleanVenue,
            day_of_week: cleanDay,
            start_time: cleanStart,
            end_time: cleanEnd,
            specific_date: cleanDate,
            notes: cleanNotes,
            created_by: req.authUser.id,
          })
          .select('id')
          .single();

        if (baseInsert.error || !baseInsert.data) {
          res.status(400).json({ error: baseInsert.error?.message || 'Unable to save timetable.', requestId });
          return;
        }
        createdId = baseInsert.data.id;

        if (cleanPath || cleanIsPublic) {
          await supabase.from('media_items').insert({
            title: cleanFileName || cleanCourseTitle,
            description: JSON.stringify({ is_public: cleanIsPublic }),
            category: `timetable:${createdId}`,
            media_type: cleanMime?.startsWith('image/') ? 'image' : 'poster',
            storage_bucket: cleanBucket || 'timetable-record',
            storage_path: cleanPath || 'none',
            mime_type: cleanMime || 'application/json',
            uploaded_by: req.authUser.id,
          });
        }
      } else {
        // Store university_timetable, exam, or lecturer_notice in media_items companion store until 004 runs
        const companionInsert = await supabase
          .from('media_items')
          .insert({
            title: cleanFileName || cleanTitle || cleanCourseTitle,
            description: JSON.stringify({
              schedule_type: cleanType,
              title: cleanTitle,
              course_code: cleanCourseCode,
              course_title: cleanCourseTitle,
              lecturer_name: cleanLecturer,
              venue: cleanVenue,
              day_of_week: cleanDay,
              start_time: cleanStart,
              end_time: cleanEnd,
              specific_date: cleanDate,
              notes: cleanNotes,
              is_public: cleanIsPublic,
              attachment_bucket: cleanBucket,
              attachment_path: cleanPath,
              attachment_mime_type: cleanMime,
              attachment_file_name: cleanFileName,
            }),
            category: `timetable-entry:${cleanType}`,
            media_type: cleanMime?.startsWith('image/') ? 'image' : 'poster',
            storage_bucket: cleanBucket || 'timetable-record',
            storage_path: cleanPath || 'none',
            mime_type: cleanMime || 'application/json',
            uploaded_by: req.authUser.id,
          })
          .select('id')
          .single();

        if (companionInsert.error || !companionInsert.data) {
          res.status(400).json({
            error: companionInsert.error?.message || 'Unable to save timetable notice.',
            requestId,
          });
          return;
        }
        createdId = companionInsert.data.id;
      }
    } else if (fullInsert.error || !fullInsert.data) {
      logError('admin-timetables', 'INSERT_FAILED', fullInsert.error, { requestId });
      res.status(400).json({ error: fullInsert.error?.message || 'Unable to save timetable entry.', requestId });
      return;
    } else {
      createdId = fullInsert.data.id;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'TIMETABLE_NOTICE_CREATED',
      targetType: 'timetable',
      targetId: createdId,
      outcome: 'SUCCESS',
      summary: `Added ${cleanType.replace(/_/g, ' ')}: ${cleanTitle || cleanCourseCode} (${cleanCourseTitle}).`,
      details: {
        schedule_type: cleanType,
        course_code: cleanCourseCode,
        lecturer_name: cleanLecturer,
        is_public: cleanIsPublic,
        hasAttachment: Boolean(cleanPath),
        usedCompanionFallback,
      },
    });

    const refreshed = await fetchTimetableNotices(supabase, { publicOnly: false, limit: 200 });
    const created = refreshed.items.find((item) => item.id === createdId) || null;
    res.status(201).json({ item: created, requestId });
  } catch (err) {
    logError('admin-timetables', 'CREATE_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error saving timetable entry.', requestId });
  }
});

router.patch('/timetables/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const itemId = req.params.id;
  const { isPublic, notes, venue, dayOfWeek, startTime, endTime } = req.body || {};

  try {
    const { items } = await fetchTimetableNotices(supabase, { publicOnly: false, limit: 250 });
    const existing = items.find((item) => item.id === itemId);
    if (!existing) {
      res.status(404).json({ error: 'Timetable or notice entry not found.', requestId });
      return;
    }

    if (existing.storageSource === 'companion') {
      const updatedMeta = {
        ...existing,
        is_public: typeof isPublic === 'boolean' ? isPublic : existing.is_public,
        notes: typeof notes === 'string' ? notes.trim() || null : existing.notes,
        venue: typeof venue === 'string' && venue.trim() ? venue.trim() : existing.venue,
        day_of_week:
          typeof dayOfWeek === 'string' && dayOfWeek.trim() ? dayOfWeek.trim() : existing.day_of_week,
        start_time:
          typeof startTime === 'string' && startTime.trim() ? startTime.trim() : existing.start_time,
        end_time: typeof endTime === 'string' && endTime.trim() ? endTime.trim() : existing.end_time,
      };
      const { error } = await supabase
        .from('media_items')
        .update({ description: JSON.stringify(updatedMeta) })
        .eq('id', itemId);

      if (error) {
        res.status(400).json({ error: error.message || 'Unable to update entry.', requestId });
        return;
      }
    } else {
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (typeof isPublic === 'boolean') updates.is_public = isPublic;
      if (typeof notes === 'string') updates.notes = notes.trim() || null;
      if (typeof venue === 'string' && venue.trim()) updates.venue = venue.trim();
      if (typeof dayOfWeek === 'string' && dayOfWeek.trim()) updates.day_of_week = dayOfWeek.trim();
      if (typeof startTime === 'string' && startTime.trim()) updates.start_time = startTime.trim();
      if (typeof endTime === 'string' && endTime.trim()) updates.end_time = endTime.trim();

      const updateRes = await supabase
        .from('timetables')
        .update(updates)
        .eq('id', itemId)
        .select('id')
        .single();

      if (updateRes.error && isSchemaUpgradeMissingError(updateRes.error)) {
        delete updates.is_public;
        const baseUpdate = await supabase.from('timetables').update(updates).eq('id', itemId);
        if (baseUpdate.error) {
          res.status(400).json({ error: baseUpdate.error.message, requestId });
          return;
        }
        if (typeof isPublic === 'boolean') {
          const { data: comp } = await supabase
            .from('media_items')
            .select('id')
            .eq('category', `timetable:${itemId}`)
            .maybeSingle();
          if (comp) {
            await supabase
              .from('media_items')
              .update({ description: JSON.stringify({ is_public: isPublic }) })
              .eq('id', comp.id);
          } else {
            await supabase.from('media_items').insert({
              title: existing.course_title,
              description: JSON.stringify({ is_public: isPublic }),
              category: `timetable:${itemId}`,
              media_type: 'poster',
              storage_bucket: 'timetable-record',
              storage_path: 'none',
              mime_type: 'application/json',
              uploaded_by: req.authUser.id,
            });
          }
        }
      } else if (updateRes.error) {
        res.status(400).json({ error: updateRes.error.message || 'Unable to update entry.', requestId });
        return;
      }
    }

    const refreshed = await fetchTimetableNotices(supabase, { publicOnly: false, limit: 250 });
    const updated = refreshed.items.find((item) => item.id === itemId) || null;
    res.json({ item: updated, requestId });
  } catch (err) {
    logError('admin-timetables', 'UPDATE_EXCEPTION', err, { requestId, itemId });
    res.status(500).json({ error: 'Unexpected error updating timetable entry.', requestId });
  }
});

router.delete('/timetables/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const itemId = req.params.id;
  try {
    const { items } = await fetchTimetableNotices(supabase, { publicOnly: false, limit: 250 });
    const existing = items.find((item) => item.id === itemId);
    if (!existing) {
      res.status(404).json({ error: 'Timetable or notice entry not found.', requestId });
      return;
    }

    await removeStorageObjectQuietly(supabase, existing.attachment_bucket, existing.attachment_path);

    if (existing.storageSource === 'companion') {
      const { error } = await supabase.from('media_items').delete().eq('id', itemId);
      if (error) {
        res.status(400).json({ error: error.message || 'Unable to delete entry.', requestId });
        return;
      }
    } else {
      await supabase.from('media_items').delete().eq('category', `timetable:${itemId}`);
      const { error } = await supabase.from('timetables').delete().eq('id', itemId);
      if (error) {
        res.status(400).json({ error: error.message || 'Unable to delete entry.', requestId });
        return;
      }
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'TIMETABLE_NOTICE_DELETED',
      targetType: 'timetable',
      targetId: itemId,
      outcome: 'SUCCESS',
      summary: `Deleted ${existing.schedule_type.replace(/_/g, ' ')}: ${existing.title || existing.course_code}.`,
      details: {
        schedule_type: existing.schedule_type,
        course_code: existing.course_code,
      },
    });

    res.json({ deleted: true, requestId });
  } catch (err) {
    logError('admin-timetables', 'DELETE_EXCEPTION', err, { requestId, itemId });
    res.status(500).json({ error: 'Unexpected error deleting timetable entry.', requestId });
  }
});

export default router;
