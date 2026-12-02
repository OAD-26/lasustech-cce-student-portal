import { Router, type Request, type Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.ts';

const router = Router();

router.get('/overview', async (_req: Request, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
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
  } catch {
    res.status(500).json({
      connected: false,
      schemaReady: false,
      settings: null,
      announcements: [],
    });
  }
});

export default router;
