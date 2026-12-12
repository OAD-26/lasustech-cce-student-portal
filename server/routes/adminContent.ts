import { Router, type Response } from 'express';
import multer from 'multer';
import { getSupabaseAdmin } from '../config/supabase.ts';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import {
  checkMediaSchemaUpgraded,
  encodeMediaCenterDescription,
  fetchAnnouncementsWithMedia,
  fetchCoursesWithMaterials,
  fetchDepartmentalMediaItems,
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
  createSignedReadUrl,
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

  const { bucket, fileName, mimeType, fileSizeBytes, purpose } = req.body || {};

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
          : bucket === 'course-materials'
            ? 'materials'
            : bucket === 'past-questions'
              ? 'past-questions'
              : purpose === 'media-center'
                ? 'media-center'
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

      const purpose = req.body?.purpose;
      const folder =
        bucket === 'announcement-attachments'
          ? 'announcements'
          : bucket === 'payment-receipts'
            ? 'receipts'
            : bucket === 'course-materials'
              ? 'materials'
              : bucket === 'past-questions'
                ? 'past-questions'
                : purpose === 'media-center'
                  ? 'media-center'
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
  const {
    scheduleType,
    title,
    courseCode,
    courseTitle,
    lecturerName,
    specificDate,
    isPublic,
    notes,
    venue,
    dayOfWeek,
    startTime,
    endTime,
  } = req.body || {};

  try {
    const { items } = await fetchTimetableNotices(supabase, { publicOnly: false, limit: 250 });
    const existing = items.find((item) => item.id === itemId);
    if (!existing) {
      res.status(404).json({ error: 'Timetable or notice entry not found.', requestId });
      return;
    }

    const nextType: TimetableScheduleType = VALID_SCHEDULE_TYPES.has(scheduleType)
      ? scheduleType
      : existing.schedule_type;
    const nextTitle =
      title !== undefined
        ? typeof title === 'string' && title.trim()
          ? title.trim()
          : null
        : existing.title;
    const nextCourseCode =
      typeof courseCode === 'string' && courseCode.trim()
        ? courseCode.trim().toUpperCase()
        : existing.course_code;
    const nextCourseTitle =
      typeof courseTitle === 'string' && courseTitle.trim()
        ? courseTitle.trim()
        : existing.course_title;
    const nextLecturer =
      typeof lecturerName === 'string' && lecturerName.trim()
        ? lecturerName.trim()
        : existing.lecturer_name;
    const nextDate =
      specificDate !== undefined
        ? typeof specificDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(specificDate.trim())
          ? specificDate.trim()
          : null
        : existing.specific_date;
    const nextIsPublic = typeof isPublic === 'boolean' ? isPublic : existing.is_public;
    const nextNotes =
      notes !== undefined
        ? typeof notes === 'string' && notes.trim()
          ? notes.trim()
          : null
        : existing.notes;
    const nextVenue = typeof venue === 'string' && venue.trim() ? venue.trim() : existing.venue;
    const nextDay =
      typeof dayOfWeek === 'string' && dayOfWeek.trim() ? dayOfWeek.trim() : existing.day_of_week;
    const nextStart =
      typeof startTime === 'string' && startTime.trim() ? startTime.trim() : existing.start_time;
    const nextEnd =
      typeof endTime === 'string' && endTime.trim() ? endTime.trim() : existing.end_time;

    if (existing.storageSource === 'companion') {
      const updatedMeta = {
        ...existing,
        schedule_type: nextType,
        title: nextTitle,
        course_code: nextCourseCode,
        course_title: nextCourseTitle,
        lecturer_name: nextLecturer,
        specific_date: nextDate,
        is_public: nextIsPublic,
        notes: nextNotes,
        venue: nextVenue,
        day_of_week: nextDay,
        start_time: nextStart,
        end_time: nextEnd,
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
      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
        schedule_type: nextType,
        title: nextTitle,
        course_code: nextCourseCode,
        course_title: nextCourseTitle,
        lecturer_name: nextLecturer,
        specific_date: nextDate,
        is_public: nextIsPublic,
        notes: nextNotes,
        venue: nextVenue,
        day_of_week: nextDay,
        start_time: nextStart,
        end_time: nextEnd,
      };

      const updateRes = await supabase
        .from('timetables')
        .update(updates)
        .eq('id', itemId)
        .select('id')
        .single();

      if (updateRes.error && isSchemaUpgradeMissingError(updateRes.error)) {
        delete updates.is_public;
        delete updates.title;
        if (nextType !== 'lecture' && nextType !== 'practical') {
          updates.schedule_type = existing.schedule_type;
        }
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
              title: nextCourseTitle,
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

// ----------------------------------------------------------------------------
// 4. COURSES CATALOG & PROTECTED COURSE MATERIALS / PAST QUESTIONS CRUD
// ----------------------------------------------------------------------------
const VALID_MATERIAL_TYPES = new Set(['note', 'handout', 'past_question']);

router.get('/courses', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const result = await fetchCoursesWithMaterials(supabase);
    if (result.error) {
      logError('admin-courses', 'LIST_FAILED', result.error, { requestId });
      res.status(500).json({ error: 'Unable to load courses and materials.', requestId });
      return;
    }

    res.json({
      courses: result.courses,
      materials: result.materials,
      requestId,
    });
  } catch (err) {
    logError('admin-courses', 'LIST_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error loading courses.', requestId });
  }
});

router.post('/courses', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const { courseCode, courseTitle, level, semester, units, description } = req.body || {};

  if (typeof courseCode !== 'string' || !courseCode.trim() || typeof courseTitle !== 'string' || !courseTitle.trim()) {
    res.status(400).json({ error: 'Course code and course title are required.', requestId });
    return;
  }

  const cleanCode = courseCode.trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 40);
  const cleanTitle = courseTitle.trim().slice(0, 140);
  const parsedLevel = [100, 200, 300, 400, 500].includes(Number(level)) ? Number(level) : 100;
  const cleanSemester =
    typeof semester === 'string' && semester.trim() ? semester.trim().slice(0, 40) : 'First Semester';
  const parsedUnits = Number.isInteger(Number(units)) && Number(units) >= 0 && Number(units) <= 12
    ? Number(units)
    : 2;
  const cleanDesc = typeof description === 'string' && description.trim() ? description.trim().slice(0, 500) : null;

  try {
    const { data, error } = await supabase
      .from('courses')
      .insert({
        course_code: cleanCode,
        course_title: cleanTitle,
        level: parsedLevel,
        semester: cleanSemester,
        units: parsedUnits,
        description: cleanDesc,
      })
      .select('id, course_code, course_title, level, semester, units, description, created_at')
      .single();

    if (error) {
      logError('admin-courses', 'CREATE_FAILED', error, { requestId, cleanCode });
      res.status(error.code === '23505' ? 409 : 400).json({
        error:
          error.code === '23505'
            ? `Course "${cleanCode}" already exists.`
            : error.message || 'Unable to add course.',
        requestId,
      });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'COURSE_CREATED',
      targetType: 'course',
      targetId: data.id,
      outcome: 'SUCCESS',
      summary: `Added course ${cleanCode} (${cleanTitle}).`,
      details: { course_code: cleanCode, course_title: cleanTitle, level: parsedLevel, units: parsedUnits },
    });

    res.status(201).json({ course: data, requestId });
  } catch (err) {
    logError('admin-courses', 'CREATE_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error creating course.', requestId });
  }
});

router.patch('/courses/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const courseId = req.params.id;
  const { courseCode, courseTitle, level, semester, units, description } = req.body || {};

  try {
    const { data: existing, error: findErr } = await supabase
      .from('courses')
      .select('*')
      .eq('id', courseId)
      .maybeSingle();

    if (findErr) {
      res.status(500).json({ error: 'Unable to look up course.', requestId });
      return;
    }
    if (!existing) {
      res.status(404).json({ error: 'Course not found.', requestId });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (typeof courseCode === 'string' && courseCode.trim()) {
      updates.course_code = courseCode.trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 40);
    }
    if (typeof courseTitle === 'string' && courseTitle.trim()) {
      updates.course_title = courseTitle.trim().slice(0, 140);
    }
    if (level !== undefined && [100, 200, 300, 400, 500].includes(Number(level))) {
      updates.level = Number(level);
    }
    if (typeof semester === 'string' && semester.trim()) {
      updates.semester = semester.trim().slice(0, 40);
    }
    if (units !== undefined && Number.isInteger(Number(units)) && Number(units) >= 0 && Number(units) <= 12) {
      updates.units = Number(units);
    }
    if (description !== undefined) {
      updates.description =
        typeof description === 'string' && description.trim() ? description.trim().slice(0, 500) : null;
    }

    const { data, error } = await supabase
      .from('courses')
      .update(updates)
      .eq('id', courseId)
      .select('id, course_code, course_title, level, semester, units, description, created_at')
      .single();

    if (error) {
      res.status(error.code === '23505' ? 409 : 400).json({
        error:
          error.code === '23505'
            ? 'Another course already uses that course code.'
            : error.message || 'Unable to update course.',
        requestId,
      });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'COURSE_UPDATED',
      targetType: 'course',
      targetId: courseId,
      outcome: 'SUCCESS',
      summary: `Updated course ${data.course_code} (${data.course_title}).`,
      details: { previousCode: existing.course_code, updates },
    });

    res.json({ course: data, requestId });
  } catch (err) {
    logError('admin-courses', 'UPDATE_EXCEPTION', err, { requestId, courseId });
    res.status(500).json({ error: 'Unexpected error updating course.', requestId });
  }
});

router.delete('/courses/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const courseId = req.params.id;
  try {
    const { data: existing } = await supabase
      .from('courses')
      .select('id, course_code, course_title')
      .eq('id', courseId)
      .maybeSingle();

    if (!existing) {
      res.status(404).json({ error: 'Course not found.', requestId });
      return;
    }

    const { data: mats } = await supabase
      .from('course_materials')
      .select('storage_bucket, storage_path')
      .eq('course_id', courseId);

    for (const m of mats || []) {
      await removeStorageObjectQuietly(supabase, m.storage_bucket, m.storage_path);
    }

    const { error } = await supabase.from('courses').delete().eq('id', courseId);
    if (error) {
      res.status(400).json({ error: error.message || 'Unable to delete course.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'COURSE_DELETED',
      targetType: 'course',
      targetId: courseId,
      outcome: 'SUCCESS',
      summary: `Removed course ${existing.course_code} (${existing.course_title}).`,
      details: { course_code: existing.course_code },
    });

    res.json({ deleted: true, requestId });
  } catch (err) {
    logError('admin-courses', 'DELETE_EXCEPTION', err, { requestId, courseId });
    res.status(500).json({ error: 'Unexpected error deleting course.', requestId });
  }
});

router.post('/courses/:courseId/materials', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const courseId = req.params.courseId;
  const {
    title,
    description,
    materialType,
    storageBucket,
    storagePath,
    fileName,
    fileSizeBytes,
    mimeType,
  } = req.body || {};

  if (typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: 'Material title is required.', requestId });
    return;
  }

  const cleanType = VALID_MATERIAL_TYPES.has(materialType) ? materialType : 'note';
  const expectedBucket = cleanType === 'past_question' ? 'past-questions' : 'course-materials';

  if (
    typeof storageBucket !== 'string' ||
    (storageBucket !== 'course-materials' && storageBucket !== 'past-questions') ||
    typeof storagePath !== 'string' ||
    !isValidStoragePath(storagePath.trim())
  ) {
    res.status(400).json({ error: 'Please upload a valid PDF, slide deck, or document image.', requestId });
    return;
  }

  const cleanTitle = title.trim().slice(0, 160);
  const cleanDesc = typeof description === 'string' && description.trim() ? description.trim().slice(0, 500) : null;
  const cleanBucket = storageBucket || expectedBucket;
  const cleanPath = storagePath.trim();
  const cleanFileName =
    typeof fileName === 'string' && fileName.trim() ? sanitizeUploadFileName(fileName) : `${cleanTitle}.pdf`;
  const cleanMime =
    typeof mimeType === 'string' && mimeType.trim()
      ? mimeType.trim().toLowerCase().split(';')[0]
      : 'application/pdf';
  const parsedSize = Number.isFinite(Number(fileSizeBytes)) && Number(fileSizeBytes) >= 0 ? Number(fileSizeBytes) : 0;

  try {
    const { data: course } = await supabase
      .from('courses')
      .select('id, course_code, course_title')
      .eq('id', courseId)
      .maybeSingle();

    if (!course) {
      res.status(404).json({ error: 'Selected course was not found.', requestId });
      return;
    }

    const { data, error } = await supabase
      .from('course_materials')
      .insert({
        course_id: courseId,
        title: cleanTitle,
        description: cleanDesc,
        material_type: cleanType,
        storage_bucket: cleanBucket,
        storage_path: cleanPath,
        file_name: cleanFileName,
        file_size_bytes: parsedSize,
        mime_type: cleanMime,
        uploaded_by: req.authUser.id,
      })
      .select('*')
      .single();

    if (error || !data) {
      logError('admin-course-materials', 'INSERT_FAILED', error, { requestId, courseId });
      res.status(400).json({ error: error?.message || 'Unable to save course material.', requestId });
      return;
    }

    const signedUrl = await createSignedReadUrl(supabase, cleanBucket, cleanPath, 3600);

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'COURSE_MATERIAL_UPLOADED',
      targetType: 'course_material',
      targetId: data.id,
      outcome: 'SUCCESS',
      summary: `Uploaded ${cleanType.replace('_', ' ')} "${cleanTitle}" under ${course.course_code}.`,
      details: {
        course_code: course.course_code,
        material_type: cleanType,
        file_name: cleanFileName,
        storage_bucket: cleanBucket,
      },
    });

    res.status(201).json({
      material: {
        ...data,
        signed_url: signedUrl,
      },
      requestId,
    });
  } catch (err) {
    logError('admin-course-materials', 'CREATE_EXCEPTION', err, { requestId, courseId });
    res.status(500).json({ error: 'Unexpected error saving course material.', requestId });
  }
});

router.delete('/course-materials/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const materialId = req.params.id;
  try {
    const { data: existing } = await supabase
      .from('course_materials')
      .select('id, title, storage_bucket, storage_path, course_id')
      .eq('id', materialId)
      .maybeSingle();

    if (!existing) {
      res.status(404).json({ error: 'Course material not found.', requestId });
      return;
    }

    await removeStorageObjectQuietly(supabase, existing.storage_bucket, existing.storage_path);
    const { error } = await supabase.from('course_materials').delete().eq('id', materialId);
    if (error) {
      res.status(400).json({ error: error.message || 'Unable to delete material.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'COURSE_MATERIAL_DELETED',
      targetType: 'course_material',
      targetId: materialId,
      outcome: 'SUCCESS',
      summary: `Deleted protected course material "${existing.title}".`,
      details: { course_id: existing.course_id },
    });

    res.json({ deleted: true, requestId });
  } catch (err) {
    logError('admin-course-materials', 'DELETE_EXCEPTION', err, { requestId, materialId });
    res.status(500).json({ error: 'Unexpected error deleting course material.', requestId });
  }
});

// ----------------------------------------------------------------------------
// 5. DEPARTMENTAL MEDIA CENTRE CRUD (Student-only by default, toggleable to Public)
// ----------------------------------------------------------------------------
const VALID_MEDIA_CENTER_CATEGORIES = new Set([
  'events',
  'departmental',
  'orientation',
  'posters',
  'laboratory',
]);

router.get('/media-center', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const result = await fetchDepartmentalMediaItems(supabase, { publicOnly: false, limit: 120 });
    if (result.error) {
      logError('admin-media-center', 'LIST_FAILED', result.error, { requestId });
      res.status(500).json({ error: 'Unable to load Departmental Media Centre.', requestId });
      return;
    }
    res.json({ items: result.items, requestId });
  } catch (err) {
    logError('admin-media-center', 'LIST_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error loading Media Centre.', requestId });
  }
});

router.post('/media-center', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const {
    title,
    description,
    category,
    mediaType,
    isPublic,
    storageBucket,
    storagePath,
    mimeType,
    fileName,
    externalMediaUrl,
  } = req.body || {};

  if (typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: 'Media item title is required.', requestId });
    return;
  }

  const cleanTitle = title.trim().slice(0, 160);
  const cleanDesc = typeof description === 'string' && description.trim() ? description.trim().slice(0, 600) : null;
  const cleanCategory =
    typeof category === 'string' && VALID_MEDIA_CENTER_CATEGORIES.has(category.trim())
      ? category.trim()
      : 'departmental';
  const cleanIsPublic = isPublic === true; // defaults to false (Verified Students Only)

  let cleanBucket = 'student-media';
  let cleanPath = '';
  let cleanMime = 'image/jpeg';
  let cleanFileName: string | null = null;
  let cleanExternalUrl: string | null = null;
  let cleanMediaType: 'image' | 'poster' | 'video' =
    mediaType === 'poster' || mediaType === 'video' ? mediaType : 'image';

  if (typeof storageBucket === 'string' && typeof storagePath === 'string' && storagePath.trim()) {
    if (!isAllowedBucket(storageBucket) || !isValidStoragePath(storagePath.trim())) {
      res.status(400).json({ error: 'Invalid storage file reference.', requestId });
      return;
    }
    cleanBucket = storageBucket;
    cleanPath = storagePath.trim();
    cleanMime =
      typeof mimeType === 'string' && mimeType.trim()
        ? mimeType.trim().toLowerCase().split(';')[0]
        : 'image/jpeg';
    cleanFileName =
      typeof fileName === 'string' && fileName.trim() ? sanitizeUploadFileName(fileName) : cleanTitle;
    if (cleanMime.startsWith('video/')) {
      cleanMediaType = 'video';
    }
  } else if (typeof externalMediaUrl === 'string' && externalMediaUrl.trim()) {
    const safeUrl = sanitizeExternalHttpUrl(externalMediaUrl);
    if (!safeUrl) {
      res.status(400).json({ error: 'External media link must be a valid https:// or http:// URL.', requestId });
      return;
    }
    cleanBucket = 'external-url';
    cleanPath = safeUrl;
    cleanExternalUrl = safeUrl;
    const lower = safeUrl.toLowerCase();
    cleanMediaType =
      mediaType === 'video' ||
      lower.includes('youtube.com') ||
      lower.includes('youtu.be') ||
      lower.includes('vimeo.com') ||
      /\.(mp4|webm|mov)(\?|$)/.test(lower)
        ? 'video'
        : mediaType === 'poster'
          ? 'poster'
          : 'image';
    cleanMime = cleanMediaType === 'video' ? 'video/mp4' : 'image/jpeg';
  } else {
    res.status(400).json({ error: 'Please upload a photo, poster, PDF, or video (or provide a link).', requestId });
    return;
  }

  try {
    let createdId: string | null = null;

    const fullInsert = await supabase
      .from('media_items')
      .insert({
        title: cleanTitle,
        description: cleanDesc,
        category: cleanCategory,
        media_type: cleanMediaType,
        storage_bucket: cleanBucket,
        storage_path: cleanPath,
        mime_type: cleanMime,
        is_public: cleanIsPublic,
        file_name: cleanFileName,
        external_media_url: cleanExternalUrl,
        uploaded_by: req.authUser.id,
      })
      .select('id')
      .single();

    if (fullInsert.error && isSchemaUpgradeMissingError(fullInsert.error)) {
      const encodedDesc = encodeMediaCenterDescription({
        text: cleanDesc,
        is_public: cleanIsPublic,
        file_name: cleanFileName,
        external_media_url: cleanExternalUrl,
      });

      const baseInsert = await supabase
        .from('media_items')
        .insert({
          title: cleanTitle,
          description: encodedDesc,
          category: cleanCategory,
          media_type: cleanMediaType,
          storage_bucket: cleanBucket,
          storage_path: cleanPath,
          mime_type: cleanMime,
          uploaded_by: req.authUser.id,
        })
        .select('id')
        .single();

      if (baseInsert.error || !baseInsert.data) {
        logError('admin-media-center', 'BASE_INSERT_FAILED', baseInsert.error, { requestId });
        res.status(400).json({ error: baseInsert.error?.message || 'Unable to upload media item.', requestId });
        return;
      }
      createdId = baseInsert.data.id;
    } else if (fullInsert.error || !fullInsert.data) {
      logError('admin-media-center', 'INSERT_FAILED', fullInsert.error, { requestId });
      res.status(400).json({ error: fullInsert.error?.message || 'Unable to upload media item.', requestId });
      return;
    } else {
      createdId = fullInsert.data.id;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'MEDIA_CENTER_CREATED',
      targetType: 'media_item',
      targetId: createdId,
      outcome: 'SUCCESS',
      summary: `Added ${cleanMediaType} "${cleanTitle}" to Media Centre (${cleanIsPublic ? 'Public & Students' : 'Students Only'}).`,
      details: {
        title: cleanTitle,
        category: cleanCategory,
        media_type: cleanMediaType,
        is_public: cleanIsPublic,
      },
    });

    const refreshed = await fetchDepartmentalMediaItems(supabase, { publicOnly: false, limit: 120 });
    const created = refreshed.items.find((i) => i.id === createdId) || null;
    res.status(201).json({ item: created, requestId });
  } catch (err) {
    logError('admin-media-center', 'CREATE_EXCEPTION', err, { requestId });
    res.status(500).json({ error: 'Unexpected error publishing media item.', requestId });
  }
});

router.patch('/media-center/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const itemId = req.params.id;
  const { title, description, category, mediaType, isPublic } = req.body || {};

  try {
    const { items } = await fetchDepartmentalMediaItems(supabase, { publicOnly: false, limit: 200 });
    const existing = items.find((i) => i.id === itemId);
    if (!existing) {
      res.status(404).json({ error: 'Media Centre item not found.', requestId });
      return;
    }

    const nextTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 160) : existing.title;
    const nextDesc =
      description !== undefined
        ? typeof description === 'string' && description.trim()
          ? description.trim().slice(0, 600)
          : null
        : existing.description;
    const nextCat =
      typeof category === 'string' && VALID_MEDIA_CENTER_CATEGORIES.has(category.trim())
        ? category.trim()
        : existing.category;
    const nextMediaType =
      mediaType === 'image' || mediaType === 'poster' || mediaType === 'video'
        ? mediaType
        : existing.media_type;
    const nextIsPublic = typeof isPublic === 'boolean' ? isPublic : existing.is_public;

    const fullUpdate = await supabase
      .from('media_items')
      .update({
        title: nextTitle,
        description: nextDesc,
        category: nextCat,
        media_type: nextMediaType,
        is_public: nextIsPublic,
        updated_at: new Date().toISOString(),
      })
      .eq('id', itemId)
      .select('id')
      .single();

    if (fullUpdate.error && isSchemaUpgradeMissingError(fullUpdate.error)) {
      const encodedDesc = encodeMediaCenterDescription({
        text: nextDesc,
        is_public: nextIsPublic,
        file_name: existing.file_name,
        external_media_url: existing.external_media_url,
      });

      const baseUpdate = await supabase
        .from('media_items')
        .update({
          title: nextTitle,
          description: encodedDesc,
          category: nextCat,
          media_type: nextMediaType,
        })
        .eq('id', itemId);

      if (baseUpdate.error) {
        res.status(400).json({ error: baseUpdate.error.message || 'Unable to update media item.', requestId });
        return;
      }
    } else if (fullUpdate.error) {
      res.status(400).json({ error: fullUpdate.error.message || 'Unable to update media item.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'MEDIA_CENTER_UPDATED',
      targetType: 'media_item',
      targetId: itemId,
      outcome: 'SUCCESS',
      summary: `Updated Media Centre item "${nextTitle}" (${nextIsPublic ? 'Public & Students' : 'Students Only'}).`,
      details: {
        title: nextTitle,
        category: nextCat,
        is_public: nextIsPublic,
      },
    });

    const refreshed = await fetchDepartmentalMediaItems(supabase, { publicOnly: false, limit: 120 });
    const updated = refreshed.items.find((i) => i.id === itemId) || null;
    res.json({ item: updated, requestId });
  } catch (err) {
    logError('admin-media-center', 'UPDATE_EXCEPTION', err, { requestId, itemId });
    res.status(500).json({ error: 'Unexpected error updating Media Centre item.', requestId });
  }
});

router.delete('/media-center/:id', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  const itemId = req.params.id;
  try {
    const { items } = await fetchDepartmentalMediaItems(supabase, { publicOnly: false, limit: 200 });
    const existing = items.find((i) => i.id === itemId);
    if (!existing) {
      res.status(404).json({ error: 'Media Centre item not found.', requestId });
      return;
    }

    await removeStorageObjectQuietly(supabase, existing.storage_bucket, existing.storage_path);
    const { error } = await supabase.from('media_items').delete().eq('id', itemId);
    if (error) {
      res.status(400).json({ error: error.message || 'Unable to delete media item.', requestId });
      return;
    }

    await writeDetailedAuditLog(supabase, {
      req,
      actorId: req.authUser.id,
      action: 'MEDIA_CENTER_DELETED',
      targetType: 'media_item',
      targetId: itemId,
      outcome: 'SUCCESS',
      summary: `Deleted Media Centre item "${existing.title}".`,
      details: { title: existing.title, wasPublic: existing.is_public },
    });

    res.json({ deleted: true, requestId });
  } catch (err) {
    logError('admin-media-center', 'DELETE_EXCEPTION', err, { requestId, itemId });
    res.status(500).json({ error: 'Unexpected error deleting media item.', requestId });
  }
});

export default router;
