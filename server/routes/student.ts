import { Router, type Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.ts';
import { requireStudent, type AuthenticatedRequest } from '../middleware/auth.ts';

const router = Router();

router.use(requireStudent);

router.get('/dashboard', async (req: AuthenticatedRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  if (!supabase || !req.authUser) {
    res.status(500).json({ error: 'Database is not connected.' });
    return;
  }

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, matric_number, department, level, payment_status, activation_status')
      .eq('user_id', req.authUser.id)
      .maybeSingle();

    if (studentErr || !student) {
      res.status(404).json({ error: 'Student profile not found.' });
      return;
    }

    if (student.activation_status !== 'ACTIVATED' || student.payment_status !== 'PAID') {
      res.status(401).json({ error: 'Active paid student access required.' });
      return;
    }

    const [announcementsRes, coursesRes, settingsRes] = await Promise.all([
      supabase
        .from('announcements')
        .select('id, title, body, category, is_pinned, published_at')
        .lte('published_at', new Date().toISOString())
        .order('is_pinned', { ascending: false })
        .order('published_at', { ascending: false })
        .limit(10),
      supabase
        .from('courses')
        .select('id, course_code, course_title, level, semester, units, description')
        .eq('level', student.level)
        .order('course_code', { ascending: true }),
      supabase
        .from('portal_settings')
        .select('support_email, support_office')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    res.json({
      student,
      announcements: announcementsRes.data || [],
      courses: coursesRes.data || [],
      support: settingsRes.data || null,
    });
  } catch {
    res.status(500).json({ error: 'Unable to load student dashboard.' });
  }
});

export default router;
