import { Router, type Request, type Response } from 'express';
import { getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin } from '../config/supabase.ts';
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
      });
      return;
    }

    const { data: announcements, error: annError } = await supabase
      .from('announcements')
      .select('id, title, body, category, is_pinned, published_at')
      .eq('is_public', true)
      .lte('published_at', new Date().toISOString())
      .order('is_pinned', { ascending: false })
      .order('published_at', { ascending: false })
      .limit(6);

    if (annError) {
      logError('public-overview', 'ANNOUNCEMENTS_QUERY_FAILED', annError, {
        requestId,
        table: 'announcements',
      });
      res.json({
        connected: true,
        schemaReady: false,
        settings: settings || null,
        announcements: [],
      });
      return;
    }

    res.json({
      connected: true,
      schemaReady: true,
      settings: settings || null,
      announcements: announcements || [],
    });
  } catch (err) {
    logError('public-overview', 'UNEXPECTED_EXCEPTION', err, { requestId });
    res.status(500).json({
      connected: false,
      schemaReady: false,
      settings: null,
      announcements: [],
      requestId,
    });
  }
});

export default router;
