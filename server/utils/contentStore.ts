import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createSignedReadUrl,
  isSchemaUpgradeMissingError,
  sanitizeExternalHttpUrl,
} from './storageMedia.ts';

export type AnnouncementCategory =
  | 'general'
  | 'urgent'
  | 'academic'
  | 'practical'
  | 'timetable'
  | 'administrative';

export type TimetableScheduleType =
  | 'lecture'
  | 'practical'
  | 'university_timetable'
  | 'exam'
  | 'lecturer_notice';

export interface HydratedAnnouncement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  is_public: boolean;
  is_pinned: boolean;
  published_at: string;
  created_at?: string;
  updated_at?: string;
  media_type: 'none' | 'image' | 'video';
  media_bucket: string | null;
  media_path: string | null;
  media_mime_type: string | null;
  media_file_name: string | null;
  external_media_url: string | null;
  media_signed_url: string | null;
}

export interface HydratedTimetableNotice {
  id: string;
  schedule_type: TimetableScheduleType;
  title: string | null;
  course_code: string;
  course_title: string;
  lecturer_name: string;
  venue: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  specific_date: string | null;
  notes: string | null;
  is_public: boolean;
  attachment_bucket: string | null;
  attachment_path: string | null;
  attachment_mime_type: string | null;
  attachment_file_name: string | null;
  attachment_signed_url: string | null;
  created_at?: string;
  storageSource?: 'timetables' | 'companion';
}

interface CompanionMediaRow {
  id: string;
  title: string;
  description: string | null;
  category: string;
  media_type: 'image' | 'poster' | 'video';
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
  created_at: string;
}

export async function checkMediaSchemaUpgraded(supabase: SupabaseClient): Promise<boolean> {
  const [annCheck, ttCheck] = await Promise.all([
    supabase.from('announcements').select('id, media_type').limit(1),
    supabase.from('timetables').select('id, is_public, title').limit(1),
  ]);
  return !isSchemaUpgradeMissingError(annCheck.error) && !isSchemaUpgradeMissingError(ttCheck.error);
}

export async function fetchAnnouncementsWithMedia(
  supabase: SupabaseClient,
  options: { publicOnly?: boolean; limit?: number; onlyPublished?: boolean } = {},
): Promise<{ items: HydratedAnnouncement[]; error: { message: string; code?: string } | null }> {
  const { publicOnly = false, limit = 50, onlyPublished = true } = options;

  let query = supabase
    .from('announcements')
    .select(
      'id, title, body, category, is_public, is_pinned, published_at, created_at, updated_at, media_type, media_bucket, media_path, media_mime_type, media_file_name, external_media_url',
    )
    .order('is_pinned', { ascending: false })
    .order('published_at', { ascending: false })
    .limit(limit);

  if (publicOnly) {
    query = query.eq('is_public', true);
  }
  if (onlyPublished) {
    query = query.lte('published_at', new Date().toISOString());
  }

  let rows: Record<string, unknown>[] | null = null;
  let queryErr: { message: string; code?: string } | null = null;

  const primaryRes = await query;
  if (primaryRes.error && isSchemaUpgradeMissingError(primaryRes.error)) {
    let fallbackQuery = supabase
      .from('announcements')
      .select('id, title, body, category, is_public, is_pinned, published_at, created_at, updated_at')
      .order('is_pinned', { ascending: false })
      .order('published_at', { ascending: false })
      .limit(limit);

    if (publicOnly) fallbackQuery = fallbackQuery.eq('is_public', true);
    if (onlyPublished) fallbackQuery = fallbackQuery.lte('published_at', new Date().toISOString());

    const fallbackRes = await fallbackQuery;
    rows = (fallbackRes.data as Record<string, unknown>[] | null) || null;
    queryErr = fallbackRes.error;
  } else {
    rows = (primaryRes.data as Record<string, unknown>[] | null) || null;
    queryErr = primaryRes.error;
  }

  if (queryErr) {
    return { items: [], error: queryErr };
  }

  const companionRes = await supabase
    .from('media_items')
    .select('id, title, description, category, media_type, storage_bucket, storage_path, mime_type, created_at')
    .like('category', 'announcement:%');

  const companionMap = new Map<string, CompanionMediaRow>();
  for (const row of (companionRes.data || []) as CompanionMediaRow[]) {
    const annId = row.category.slice('announcement:'.length);
    if (annId && !companionMap.has(annId)) {
      companionMap.set(annId, row);
    }
  }

  const items = await Promise.all(
    (rows || []).map(async (raw): Promise<HydratedAnnouncement> => {
      const id = String(raw.id);
      const companion = companionMap.get(id);

      let mediaType: 'none' | 'image' | 'video' =
        raw.media_type === 'image' || raw.media_type === 'video' ? raw.media_type : 'none';
      let mediaBucket = typeof raw.media_bucket === 'string' ? raw.media_bucket : null;
      let mediaPath = typeof raw.media_path === 'string' ? raw.media_path : null;
      let mediaMime = typeof raw.media_mime_type === 'string' ? raw.media_mime_type : null;
      let mediaFileName = typeof raw.media_file_name === 'string' ? raw.media_file_name : null;
      let externalUrl = sanitizeExternalHttpUrl(raw.external_media_url);

      if (mediaType === 'none' && companion) {
        mediaType = companion.media_type === 'video' ? 'video' : 'image';
        if (companion.storage_bucket === 'external-url') {
          externalUrl = sanitizeExternalHttpUrl(companion.storage_path);
        } else {
          mediaBucket = companion.storage_bucket;
          mediaPath = companion.storage_path;
          mediaMime = companion.mime_type;
          mediaFileName = companion.title;
        }
      }

      const signedUrl = await createSignedReadUrl(supabase, mediaBucket, mediaPath, 3600);

      return {
        id,
        title: String(raw.title || ''),
        body: String(raw.body || ''),
        category: (raw.category as AnnouncementCategory) || 'general',
        is_public: Boolean(raw.is_public),
        is_pinned: Boolean(raw.is_pinned),
        published_at: String(raw.published_at || new Date().toISOString()),
        created_at: typeof raw.created_at === 'string' ? raw.created_at : undefined,
        updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
        media_type: mediaType,
        media_bucket: mediaBucket,
        media_path: mediaPath,
        media_mime_type: mediaMime,
        media_file_name: mediaFileName,
        external_media_url: externalUrl,
        media_signed_url: signedUrl || externalUrl || null,
      };
    }),
  );

  return { items, error: null };
}

export async function fetchTimetableNotices(
  supabase: SupabaseClient,
  options: { publicOnly?: boolean; limit?: number } = {},
): Promise<{ items: HydratedTimetableNotice[]; error: { message: string; code?: string } | null }> {
  const { publicOnly = false, limit = 100 } = options;

  let rows: Record<string, unknown>[] | null = null;
  let queryErr: { message: string; code?: string } | null = null;

  const primaryRes = await supabase
    .from('timetables')
    .select(
      'id, schedule_type, title, course_code, course_title, lecturer_name, venue, day_of_week, start_time, end_time, specific_date, notes, is_public, attachment_bucket, attachment_path, attachment_mime_type, attachment_file_name, created_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (primaryRes.error && isSchemaUpgradeMissingError(primaryRes.error)) {
    const fallbackRes = await supabase
      .from('timetables')
      .select(
        'id, schedule_type, course_code, course_title, lecturer_name, venue, day_of_week, start_time, end_time, specific_date, notes, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(limit);

    rows = (fallbackRes.data as Record<string, unknown>[] | null) || null;
    queryErr = fallbackRes.error;
  } else {
    rows = (primaryRes.data as Record<string, unknown>[] | null) || null;
    queryErr = primaryRes.error;
  }

  if (queryErr) {
    return { items: [], error: queryErr };
  }

  const companionRes = await supabase
    .from('media_items')
    .select('id, title, description, category, media_type, storage_bucket, storage_path, mime_type, created_at')
    .or('category.like.timetable:%,category.like.timetable-entry:%')
    .order('created_at', { ascending: false });

  const companionAttachmentMap = new Map<string, CompanionMediaRow>();
  const companionEntries: HydratedTimetableNotice[] = [];

  for (const row of (companionRes.data || []) as CompanionMediaRow[]) {
    if (row.category.startsWith('timetable:')) {
      const ttId = row.category.slice('timetable:'.length);
      if (ttId && !companionAttachmentMap.has(ttId)) {
        companionAttachmentMap.set(ttId, row);
      }
    } else if (row.category.startsWith('timetable-entry:')) {
      try {
        const meta = JSON.parse(row.description || '{}') as Partial<HydratedTimetableNotice>;
        const attachmentBucket =
          row.storage_bucket && row.storage_bucket !== 'timetable-record'
            ? row.storage_bucket
            : meta.attachment_bucket || null;
        const attachmentPath =
          row.storage_path && row.storage_path !== 'none'
            ? row.storage_path
            : meta.attachment_path || null;
        const signedUrl = await createSignedReadUrl(supabase, attachmentBucket, attachmentPath, 3600);

        companionEntries.push({
          id: row.id,
          schedule_type: (meta.schedule_type as TimetableScheduleType) || 'university_timetable',
          title: meta.title || row.title || null,
          course_code: meta.course_code || 'GENERAL',
          course_title: meta.course_title || row.title || '',
          lecturer_name: meta.lecturer_name || 'Department / University',
          venue: meta.venue || 'TBA',
          day_of_week: meta.day_of_week || 'Notice',
          start_time: meta.start_time || '',
          end_time: meta.end_time || '',
          specific_date: meta.specific_date || null,
          notes: meta.notes || null,
          is_public: Boolean(meta.is_public),
          attachment_bucket: attachmentBucket,
          attachment_path: attachmentPath,
          attachment_mime_type:
            row.mime_type && row.mime_type !== 'application/json'
              ? row.mime_type
              : meta.attachment_mime_type || null,
          attachment_file_name: meta.attachment_file_name || row.title || null,
          attachment_signed_url: signedUrl,
          created_at: row.created_at,
          storageSource: 'companion',
        });
      } catch {
        // Skip malformed companion metadata safely
      }
    }
  }

  const nativeEntries = await Promise.all(
    (rows || []).map(async (raw): Promise<HydratedTimetableNotice> => {
      const id = String(raw.id);
      const companionAttachment = companionAttachmentMap.get(id);

      const attachmentBucket =
        typeof raw.attachment_bucket === 'string'
          ? raw.attachment_bucket
          : companionAttachment && companionAttachment.storage_bucket !== 'timetable-record'
            ? companionAttachment.storage_bucket
            : null;
      const attachmentPath =
        typeof raw.attachment_path === 'string'
          ? raw.attachment_path
          : companionAttachment && companionAttachment.storage_path !== 'none'
            ? companionAttachment.storage_path
            : null;
      const attachmentMime =
        typeof raw.attachment_mime_type === 'string'
          ? raw.attachment_mime_type
          : companionAttachment?.mime_type || null;
      const attachmentFileName =
        typeof raw.attachment_file_name === 'string'
          ? raw.attachment_file_name
          : companionAttachment?.title || null;

      let parsedIsPublic = Boolean(raw.is_public);
      if (raw.is_public === undefined && companionAttachment?.description) {
        try {
          const meta = JSON.parse(companionAttachment.description) as { is_public?: boolean };
          parsedIsPublic = Boolean(meta.is_public);
        } catch {
          parsedIsPublic = false;
        }
      }

      const signedUrl = await createSignedReadUrl(supabase, attachmentBucket, attachmentPath, 3600);

      return {
        id,
        schedule_type: (raw.schedule_type as TimetableScheduleType) || 'lecture',
        title: typeof raw.title === 'string' ? raw.title : null,
        course_code: String(raw.course_code || ''),
        course_title: String(raw.course_title || ''),
        lecturer_name: String(raw.lecturer_name || ''),
        venue: String(raw.venue || ''),
        day_of_week: String(raw.day_of_week || ''),
        start_time: String(raw.start_time || ''),
        end_time: String(raw.end_time || ''),
        specific_date: typeof raw.specific_date === 'string' ? raw.specific_date : null,
        notes: typeof raw.notes === 'string' ? raw.notes : null,
        is_public: parsedIsPublic,
        attachment_bucket: attachmentBucket,
        attachment_path: attachmentPath,
        attachment_mime_type: attachmentMime,
        attachment_file_name: attachmentFileName,
        attachment_signed_url: signedUrl,
        created_at: typeof raw.created_at === 'string' ? raw.created_at : undefined,
        storageSource: 'timetables',
      };
    }),
  );

  const combined = [...nativeEntries, ...companionEntries]
    .filter((item) => (publicOnly ? item.is_public : true))
    .sort((a, b) => {
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tB - tA;
    });

  return { items: combined, error: null };
}

export const DEFAULT_COET_100L_COURSES: {
  course_code: string;
  course_title: string;
  level: number;
  semester: string;
  units: number;
  description: string;
}[] = [
  {
    course_code: 'CEE 101',
    course_title: 'Introduction to Civil Engineering',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Foundations of civil, structural, geotechnical, and construction engineering practice.',
  },
  {
    course_code: 'PHY 107',
    course_title: 'General Physics Practical I',
    level: 100,
    semester: 'First Semester',
    units: 1,
    description: 'Practical physics laboratory experiments, mechanics, measurements, and error analysis.',
  },
  {
    course_code: 'CHM 107',
    course_title: 'General Chemistry Practical I',
    level: 100,
    semester: 'First Semester',
    units: 1,
    description: 'Practical laboratory chemistry, titrations, qualitative analysis, and safety.',
  },
  {
    course_code: 'COS 101',
    course_title: 'Introduction to Computing Sciences',
    level: 100,
    semester: 'First Semester',
    units: 3,
    description: 'Computing fundamentals, problem solving, and engineering productivity tools.',
  },
  {
    course_code: 'MTH 101',
    course_title: 'Elementary Mathematics I (Algebra & Trigonometry)',
    level: 100,
    semester: 'First Semester',
    units: 3,
    description: 'Algebra, trigonometry, complex numbers, and engineering foundations.',
  },
  {
    course_code: 'MTH 103',
    course_title: 'Elementary Mathematics III (Vectors, Geometry & Dynamics)',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Vectors, coordinate geometry, kinematics, and mechanics fundamentals.',
  },
  {
    course_code: 'PHY 101',
    course_title: 'General Physics I (Mechanics, Thermal Physics & Waves)',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Kinematics, dynamics, work, energy, gravitation, and properties of matter.',
  },
  {
    course_code: 'PHY 103',
    course_title: 'General Physics III (Behaviour of Matter)',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Heat, thermodynamics, elasticity, fluid mechanics, and kinetic theory.',
  },
  {
    course_code: 'COS 107',
    course_title: 'Computing Practical I',
    level: 100,
    semester: 'First Semester',
    units: 1,
    description: 'Hands-on computing laboratory exercises and programming fundamentals.',
  },
  {
    course_code: 'YOR 101',
    course_title: 'Use of Yoruba / Yoruba Language I',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Foundational Yoruba communication and cultural studies.',
  },
  {
    course_code: 'GET 101',
    course_title: 'Engineer in Society',
    level: 100,
    semester: 'First Semester',
    units: 1,
    description: 'Engineering ethics, professional responsibility, history, and role of engineers in society.',
  },
  {
    course_code: 'GST 111',
    course_title: 'Communication in English I',
    level: 100,
    semester: 'First Semester',
    units: 2,
    description: 'Academic writing, comprehension, technical reporting, and grammar.',
  },
];

function baseCourseCodeKey(rawCode: string): string {
  return rawCode
    .trim()
    .toUpperCase()
    .replace(/\s*-\s*PRACTICAL\b/g, '')
    .replace(/\s+/g, ' ');
}

export async function ensureDefaultCoursesExist(supabase: SupabaseClient): Promise<void> {
  const { data: markerRows } = await supabase
    .from('audit_logs')
    .select('id')
    .eq('action', 'COURSES_CATALOG_SEEDED_100L')
    .limit(1);

  if (markerRows && markerRows.length > 0) {
    return;
  }

  const { data: existing, error } = await supabase
    .from('courses')
    .select('course_code');

  if (error) return;

  const existingBaseCodes = new Set<string>();
  for (const row of existing || []) {
    if (typeof row.course_code === 'string') {
      existingBaseCodes.add(baseCourseCodeKey(row.course_code));
    }
  }

  const missing = DEFAULT_COET_100L_COURSES.filter(
    (c) => !existingBaseCodes.has(baseCourseCodeKey(c.course_code)),
  );

  if (missing.length > 0 && existingBaseCodes.size < DEFAULT_COET_100L_COURSES.length) {
    await supabase
      .from('courses')
      .upsert(missing, { onConflict: 'course_code', ignoreDuplicates: true });
  }

  await supabase.from('audit_logs').insert({
    action: 'COURSES_CATALOG_SEEDED_100L',
    target_type: 'course',
    details: {
      seededCount: missing.length,
    },
  });
}

export interface HydratedCourseRecord {
  id: string;
  course_code: string;
  course_title: string;
  level: number;
  semester: string;
  units: number;
  description: string | null;
  created_at?: string;
}

export interface HydratedCourseMaterial {
  id: string;
  course_id: string;
  title: string;
  description: string | null;
  material_type: 'note' | 'handout' | 'past_question';
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  signed_url: string | null;
  created_at: string;
}

export async function fetchCoursesWithMaterials(
  supabase: SupabaseClient,
  options: { level?: number } = {},
): Promise<{
  courses: HydratedCourseRecord[];
  materials: HydratedCourseMaterial[];
  error: { message: string; code?: string } | null;
}> {
  await ensureDefaultCoursesExist(supabase);

  let courseQuery = supabase
    .from('courses')
    .select('id, course_code, course_title, level, semester, units, description, created_at')
    .order('course_code', { ascending: true });

  if (typeof options.level === 'number') {
    courseQuery = courseQuery.eq('level', options.level);
  }

  const [coursesRes, materialsRes] = await Promise.all([
    courseQuery,
    supabase
      .from('course_materials')
      .select(
        'id, course_id, title, description, material_type, storage_bucket, storage_path, file_name, file_size_bytes, mime_type, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(300),
  ]);

  if (coursesRes.error) {
    return { courses: [], materials: [], error: coursesRes.error };
  }

  const courses = (coursesRes.data || []) as HydratedCourseRecord[];
  const courseIds = new Set(courses.map((c) => c.id));
  const rawMaterials = (materialsRes.data || []).filter((m) =>
    typeof options.level === 'number' ? courseIds.has(String(m.course_id)) : true,
  );

  const materials = await Promise.all(
    rawMaterials.map(async (m): Promise<HydratedCourseMaterial> => {
      const signedUrl = await createSignedReadUrl(
        supabase,
        String(m.storage_bucket || ''),
        String(m.storage_path || ''),
        3600,
      );
      return {
        id: String(m.id),
        course_id: String(m.course_id),
        title: String(m.title || ''),
        description: typeof m.description === 'string' ? m.description : null,
        material_type:
          m.material_type === 'handout' || m.material_type === 'past_question'
            ? m.material_type
            : 'note',
        storage_bucket: String(m.storage_bucket || 'course-materials'),
        storage_path: String(m.storage_path || ''),
        file_name: String(m.file_name || 'document.pdf'),
        file_size_bytes: Number(m.file_size_bytes || 0),
        mime_type: String(m.mime_type || 'application/pdf'),
        signed_url: signedUrl,
        created_at: String(m.created_at || new Date().toISOString()),
      };
    }),
  );

  return { courses, materials, error: null };
}

export interface HydratedMediaCenterItem {
  id: string;
  title: string;
  description: string | null;
  category: string;
  media_type: 'image' | 'poster' | 'video';
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
  file_name: string | null;
  external_media_url: string | null;
  is_public: boolean;
  media_signed_url: string | null;
  created_at: string;
}

export function encodeMediaCenterDescription(meta: {
  text: string | null;
  is_public: boolean;
  file_name: string | null;
  external_media_url: string | null;
}): string {
  return JSON.stringify({
    __mc: 1,
    text: meta.text || null,
    is_public: Boolean(meta.is_public),
    file_name: meta.file_name || null,
    external_media_url: meta.external_media_url || null,
  });
}

function parseMediaCenterDescription(rawDescription: string | null): {
  encoded: boolean;
  text: string | null;
  is_public?: boolean;
  file_name?: string | null;
  external_media_url?: string | null;
} {
  if (!rawDescription) return { encoded: false, text: null };
  const trimmed = rawDescription.trim();
  if (trimmed.startsWith('{') && trimmed.includes('"__mc":1')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        __mc?: number;
        text?: string | null;
        is_public?: boolean;
        file_name?: string | null;
        external_media_url?: string | null;
      };
      if (parsed.__mc === 1) {
        return {
          encoded: true,
          text: typeof parsed.text === 'string' ? parsed.text : null,
          is_public: Boolean(parsed.is_public),
          file_name: typeof parsed.file_name === 'string' ? parsed.file_name : null,
          external_media_url:
            typeof parsed.external_media_url === 'string' ? parsed.external_media_url : null,
        };
      }
    } catch {
      // Fallback to raw text
    }
  }
  return { encoded: false, text: rawDescription };
}

export async function fetchDepartmentalMediaItems(
  supabase: SupabaseClient,
  options: { publicOnly?: boolean; limit?: number } = {},
): Promise<{ items: HydratedMediaCenterItem[]; error: { message: string; code?: string } | null }> {
  const { publicOnly = false, limit = 100 } = options;

  let rows: Record<string, unknown>[] | null = null;
  let queryErr: { message: string; code?: string } | null = null;

  const primaryRes = await supabase
    .from('media_items')
    .select(
      'id, title, description, category, media_type, storage_bucket, storage_path, mime_type, is_public, file_name, external_media_url, created_at',
    )
    .not('category', 'like', '%:%')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (primaryRes.error && isSchemaUpgradeMissingError(primaryRes.error)) {
    const fallbackRes = await supabase
      .from('media_items')
      .select('id, title, description, category, media_type, storage_bucket, storage_path, mime_type, created_at')
      .not('category', 'like', '%:%')
      .order('created_at', { ascending: false })
      .limit(limit);

    rows = (fallbackRes.data as Record<string, unknown>[] | null) || null;
    queryErr = fallbackRes.error;
  } else {
    rows = (primaryRes.data as Record<string, unknown>[] | null) || null;
    queryErr = primaryRes.error;
  }

  if (queryErr) {
    return { items: [], error: queryErr };
  }

  // Exclude internal companion records (which always use ':' prefixes like announcement:, timetable:, payment:)
  const mediaCenterRows = (rows || []).filter((raw) => {
    const cat = String(raw.category || '');
    return !cat.includes(':');
  });

  const hydrated = await Promise.all(
    mediaCenterRows.map(async (raw): Promise<HydratedMediaCenterItem> => {
      const parsedDesc = parseMediaCenterDescription(
        typeof raw.description === 'string' ? raw.description : null,
      );
      const isPublic =
        typeof raw.is_public === 'boolean'
          ? raw.is_public
          : Boolean(parsedDesc.encoded ? parsedDesc.is_public : false);

      const fileName =
        typeof raw.file_name === 'string' && raw.file_name
          ? raw.file_name
          : parsedDesc.file_name || null;

      let externalUrl = sanitizeExternalHttpUrl(
        typeof raw.external_media_url === 'string'
          ? raw.external_media_url
          : parsedDesc.external_media_url,
      );

      const storageBucket = String(raw.storage_bucket || 'student-media');
      const storagePath = String(raw.storage_path || '');
      if (storageBucket === 'external-url' && !externalUrl) {
        externalUrl = sanitizeExternalHttpUrl(storagePath);
      }

      const signedUrl =
        storageBucket !== 'external-url' && storageBucket !== 'timetable-record'
          ? await createSignedReadUrl(supabase, storageBucket, storagePath, 3600)
          : null;

      return {
        id: String(raw.id),
        title: String(raw.title || ''),
        description: parsedDesc.text,
        category: String(raw.category || 'departmental'),
        media_type:
          raw.media_type === 'poster' || raw.media_type === 'video' ? raw.media_type : 'image',
        storage_bucket: storageBucket,
        storage_path: storagePath,
        mime_type: String(raw.mime_type || 'image/jpeg'),
        file_name: fileName,
        external_media_url: externalUrl,
        is_public: isPublic,
        media_signed_url: signedUrl || externalUrl || null,
        created_at: String(raw.created_at || new Date().toISOString()),
      };
    }),
  );

  const filtered = hydrated
    .filter((item) => (publicOnly ? item.is_public : true))
    .slice(0, limit);

  return { items: filtered, error: null };
}
