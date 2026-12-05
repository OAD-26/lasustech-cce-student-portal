import { Router, type Request, type Response } from 'express';
import { getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin } from '../config/supabase.ts';
import {
  fetchAnnouncementsWithMedia,
  fetchDepartmentalMediaItems,
  fetchTimetableNotices,
} from '../utils/contentStore.ts';
import { getRequestId, logError, logWarn } from '../utils/logger.ts';

const router = Router();

router.get('/overview', async (req: Request, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const envStatus = getEnvStatus();
    logWarn('public-overview', 'SUPABASE_UNCONFIGURED', {
      requestId,
      missingVars: envStatus.missingVars,
      runtimeSource: envStatus.runtimeSource,
    });
    res.json({
      connected: false,
      schemaReady: false,
      settings: null,
      announcements: [],
      timetables: [],
      publicMedia: [],
    });
    return;
  }

  try {
    const { data: settings, error: settingsError } = await supabase
      .from('portal_settings')
      .select('portal_name, department_name, active_level, support_email, support_office')
      .eq('id', 1)
      .maybeSingle();

    if (settingsError) {
      logError('public-overview', 'SETTINGS_QUERY_FAILED', settingsError, {
        requestId,
        table: 'portal_settings',
      });
      res.json({
        connected: true,
        schemaReady: false,
        settings: null,
        announcements: [],
        timetables: [],
        publicMedia: [],
      });
      return;
    }

    const [annResult, ttResult, mediaResult] = await Promise.all([
      fetchAnnouncementsWithMedia(supabase, {
        publicOnly: true,
        onlyPublished: true,
        limit: 12,
      }),
      fetchTimetableNotices(supabase, {
        publicOnly: true,
        limit: 30,
      }),
      fetchDepartmentalMediaItems(supabase, {
        publicOnly: true,
        limit: 12,
      }),
    ]);

    if (annResult.error) {
      logError('public-overview', 'ANNOUNCEMENTS_QUERY_FAILED', annResult.error, {
        requestId,
        table: 'announcements',
      });
      res.json({
        connected: true,
        schemaReady: false,
        settings: settings || null,
        announcements: [],
        timetables: [],
        publicMedia: [],
      });
      return;
    }

    if (ttResult.error) {
      logWarn('public-overview', 'TIMETABLES_QUERY_FAILED', {
        requestId,
        error: ttResult.error.message,
      });
    }

    if (mediaResult.error) {
      logWarn('public-overview', 'MEDIA_CENTER_QUERY_FAILED', {
        requestId,
        error: mediaResult.error.message,
      });
    }

    res.json({
      connected: true,
      schemaReady: true,
      settings: settings || null,
      announcements: annResult.items,
      timetables: ttResult.items,
      publicMedia: mediaResult.items || [],
    });
  } catch (err) {
    logError('public-overview', 'UNEXPECTED_EXCEPTION', err, { requestId });
    res.status(500).json({
      connected: false,
      schemaReady: false,
      settings: null,
      announcements: [],
      timetables: [],
      publicMedia: [],
      requestId,
    });
  }
});

export default router;
