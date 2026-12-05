import { Router, type Response } from 'express';
import { getEnvStatus } from '../config/env.ts';
import { getSupabaseAdmin } from '../config/supabase.ts';
import { requireStudent, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  fetchAnnouncementsWithMedia,
  fetchCoursesWithMaterials,
  fetchDepartmentalMediaItems,
  fetchTimetableNotices,
} from '../utils/contentStore.ts';
import { getRequestId, logError, logWarn } from '../utils/logger.ts';

const router = Router();

router.use(requireStudent);

router.get('/dashboard', async (req: AuthenticatedRequest, res: Response) => {
  const requestId = getRequestId(req);
  const supabase = getSupabaseAdmin();

  if (!supabase || !req.authUser) {
    const envStatus = getEnvStatus();
    logError('student-dashboard', 'SUPABASE_OR_AUTH_UNAVAILABLE', new Error('Missing client or authUser'), {
      requestId,
      hasAuthUser: Boolean(req.authUser),
      missingVars: envStatus.missingVars,
    });
    res.status(500).json({ error: 'Database is not connected.', requestId });
    return;
  }

  try {
    const { data: student, error: studentErr } = await supabase
      .from('students')
      .select('id, first_name, surname, other_names, matric_number, department, level, payment_status, activation_status')
      .eq('user_id', req.authUser.id)
      .maybeSingle();

    if (studentErr) {
      logError('student-dashboard', 'STUDENT_QUERY_FAILED', studentErr, {
        requestId,
        userId: req.authUser.id,
        matricNumber: req.authUser.matricNumber,
      });
      res.status(500).json({ error: 'Unable to load student profile.', requestId });
      return;
    }

    if (!student) {
      logWarn('student-dashboard', 'STUDENT_RECORD_NOT_FOUND', {
        requestId,
        userId: req.authUser.id,
        matricNumber: req.authUser.matricNumber,
      });
      res.status(404).json({ error: 'Student profile not found.', requestId });
      return;
    }

    if (student.activation_status !== 'ACTIVATED' || student.payment_status !== 'PAID') {
      logWarn('student-dashboard', 'STUDENT_ACCESS_DENIED_STATUS', {
        requestId,
        userId: req.authUser.id,
        studentId: student.id,
        matricNumber: student.matric_number,
        activationStatus: student.activation_status,
        paymentStatus: student.payment_status,
      });
      res.status(401).json({ error: 'Active paid student access required.', requestId });
      return;
    }

    const [announcementsRes, timetablesRes, coursesAndMatsRes, mediaCenterRes, settingsRes] =
      await Promise.all([
        fetchAnnouncementsWithMedia(supabase, {
          publicOnly: false,
          onlyPublished: true,
          limit: 30,
        }),
        fetchTimetableNotices(supabase, {
          publicOnly: false,
          limit: 100,
        }),
        fetchCoursesWithMaterials(supabase, {
          level: student.level,
        }),
        fetchDepartmentalMediaItems(supabase, {
          publicOnly: false,
          limit: 80,
        }),
        supabase
          .from('portal_settings')
          .select('support_email, support_office')
          .eq('id', 1)
          .maybeSingle(),
      ]);

    if (announcementsRes.error) {
      logError('student-dashboard', 'ANNOUNCEMENTS_FETCH_FAILED', announcementsRes.error, {
        requestId,
        studentId: student.id,
      });
    }
    if (timetablesRes.error) {
      logError('student-dashboard', 'TIMETABLES_FETCH_FAILED', timetablesRes.error, {
        requestId,
        studentId: student.id,
      });
    }
    if (coursesAndMatsRes.error) {
      logError('student-dashboard', 'COURSES_FETCH_FAILED', coursesAndMatsRes.error, {
        requestId,
        studentId: student.id,
        level: student.level,
      });
    }
    if (mediaCenterRes.error) {
      logError('student-dashboard', 'MEDIA_CENTER_FETCH_FAILED', mediaCenterRes.error, {
        requestId,
        studentId: student.id,
      });
    }
    if (settingsRes.error) {
      logError('student-dashboard', 'SETTINGS_FETCH_FAILED', settingsRes.error, {
        requestId,
        studentId: student.id,
      });
    }

    res.json({
      student,
      announcements: announcementsRes.items || [],
      timetables: timetablesRes.items || [],
      courses: coursesAndMatsRes.courses || [],
      courseMaterials: coursesAndMatsRes.materials || [],
      mediaItems: mediaCenterRes.items || [],
      support: settingsRes.data || null,
    });
  } catch (err) {
    logError('student-dashboard', 'UNEXPECTED_EXCEPTION', err, {
      requestId,
      userId: req.authUser.id,
      matricNumber: req.authUser.matricNumber,
    });
    res.status(500).json({ error: 'Unable to load student dashboard.', requestId });
  }
});

export default router;
