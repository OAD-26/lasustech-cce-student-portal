import {
  BookOpen,
  Calendar,
  ExternalLink,
  FileText,
  GraduationCap,
  HelpCircle,
  Image as ImageIcon,
  Info,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type {
  CourseMaterialType,
  MediaCenterCategory,
  PortalRoute,
  StudentDashboardData,
} from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import { formatMaterialTypeLabel } from './AdminCoursesMaterialsPanel.tsx';
import { formatMediaCategoryLabel } from './AdminMediaCenterPanel.tsx';
import { formatScheduleTypeLabel } from './AdminTimetablesPanel.tsx';
import {
  AnnouncementMediaPreview,
  TimetableAttachmentPreview,
  isSafeHttpUrl,
} from './MediaPreview.tsx';

interface StudentDashboardPageProps {
  onNavigate: (route: PortalRoute) => void;
}

type StudentSection =
  | 'announcements'
  | 'lecture-timetable'
  | 'practical-timetable'
  | 'university-notices'
  | 'materials'
  | 'past-questions'
  | 'handouts'
  | 'media'
  | 'academic-info'
  | 'support';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function StudentDashboardPage({ onNavigate }: StudentDashboardPageProps) {
  const { user, authFetch, signOut } = useAuth();
  const { showToast } = useToast();

  const [section, setSection] = useState<StudentSection>('announcements');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<StudentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Course materials & media filters
  const [selectedCourseId, setSelectedCourseId] = useState<string>('ALL');
  const [materialSearch, setMaterialSearch] = useState('');
  const [mediaCategoryFilter, setMediaCategoryFilter] = useState<'ALL' | MediaCenterCategory>('ALL');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authFetch('/api/student/dashboard');
      const parsed = await readApiResponse<StudentDashboardData>(response);
      if (!parsed.ok || !parsed.data) {
        setError(parsed.error || 'Unable to load student dashboard.');
        return;
      }
      setData(parsed.data);
    } catch (err) {
      logClientError('student-dashboard', 'LOAD_DASHBOARD_NETWORK_ERROR', err, {
        endpoint: '/api/student/dashboard',
        matricNumber: user?.matricNumber || null,
      });
      const detail = err instanceof Error ? err.message : 'Connection failed';
      setError(`Network error loading your dashboard (${detail}).`);
    } finally {
      setLoading(false);
    }
  }, [authFetch, user?.matricNumber]);

  useEffect(() => {
    if (!user || user.role !== 'student') {
      onNavigate('student-login');
      return;
    }
    loadDashboard();
  }, [user, loadDashboard, onNavigate]);

  const handleLogout = async () => {
    await signOut();
    showToast('Signed out', 'info');
    onNavigate('home');
  };

  const courses = useMemo(() => data?.courses || [], [data?.courses]);
  const allMaterials = useMemo(() => data?.courseMaterials || [], [data?.courseMaterials]);
  const mediaItems = useMemo(() => data?.mediaItems || [], [data?.mediaItems]);

  const materialCountByCourse = useMemo(() => {
    const map = new Map<string, { notes: number; handouts: number; pastQuestions: number }>();
    for (const m of allMaterials) {
      const curr = map.get(m.course_id) || { notes: 0, handouts: 0, pastQuestions: 0 };
      if (m.material_type === 'note') curr.notes += 1;
      else if (m.material_type === 'handout') curr.handouts += 1;
      else if (m.material_type === 'past_question') curr.pastQuestions += 1;
      map.set(m.course_id, curr);
    }
    return map;
  }, [allMaterials]);

  if (!user || user.role !== 'student') {
    return null;
  }

  const navItems: { id: StudentSection; label: string; icon: typeof Megaphone }[] = [
    { id: 'announcements', label: 'Announcements', icon: Megaphone },
    { id: 'lecture-timetable', label: 'Lecture Timetable', icon: Calendar },
    { id: 'practical-timetable', label: 'Practical Timetable', icon: GraduationCap },
    { id: 'university-notices', label: 'University TT & Notices', icon: FileText },
    { id: 'materials', label: 'Course Materials', icon: BookOpen },
    { id: 'past-questions', label: 'Past Questions', icon: FileText },
    { id: 'handouts', label: 'Handouts', icon: FileText },
    { id: 'media', label: 'Media Centre', icon: ImageIcon },
    { id: 'academic-info', label: 'Academic Info', icon: Info },
    { id: 'support', label: 'Student Support', icon: HelpCircle },
  ];

  const profile = data?.student;

  const renderMaterialSection = (targetType: CourseMaterialType, emptyNoun: string) => {
    if (loading) {
      return (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading protected {emptyNoun}...
        </div>
      );
    }

    const q = materialSearch.trim().toLowerCase();
    const visibleCourses = courses.filter((course) => {
      if (selectedCourseId !== 'ALL' && course.id !== selectedCourseId) return false;
      if (!q) return true;
      const matchesCourse =
        course.course_code.toLowerCase().includes(q) ||
        course.course_title.toLowerCase().includes(q);
      const matchesFiles = allMaterials.some(
        (m) =>
          m.course_id === course.id &&
          m.material_type === targetType &&
          (m.title.toLowerCase().includes(q) ||
            m.file_name.toLowerCase().includes(q) ||
            (m.description || '').toLowerCase().includes(q)),
      );
      return matchesCourse || matchesFiles;
    });

    const totalMatching = allMaterials.filter((m) => m.material_type === targetType).length;

    return (
      <div className="space-y-4">
        {/* Filter Toolbar */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Lock className="h-4 w-4 text-[#A87E15]" />
            <span>
              Showing <strong className="text-[#0B1F3A] tabular-nums">{totalMatching}</strong>{' '}
              protected {emptyNoun} across{' '}
              <strong className="text-[#0B1F3A] tabular-nums">{courses.length}</strong> courses
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                value={materialSearch}
                onChange={(e) => setMaterialSearch(e.target.value)}
                placeholder="Search course or file..."
                className="h-9 w-48 rounded-lg border border-slate-300 pl-8 pr-3 text-xs focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
            <select
              aria-label="Filter by course"
              value={selectedCourseId}
              onChange={(e) => setSelectedCourseId(e.target.value)}
              className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-700"
            >
              <option value="ALL">All Courses ({courses.length})</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.course_code} — {c.course_title}
                </option>
              ))}
            </select>
          </div>
        </div>

        {visibleCourses.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            No courses match your search filter.
          </div>
        ) : (
          <div className="space-y-4">
            {visibleCourses.map((course) => {
              const items = allMaterials.filter((m) => {
                if (m.course_id !== course.id || m.material_type !== targetType) return false;
                if (
                  q &&
                  !course.course_code.toLowerCase().includes(q) &&
                  !course.course_title.toLowerCase().includes(q)
                ) {
                  return (
                    m.title.toLowerCase().includes(q) ||
                    m.file_name.toLowerCase().includes(q) ||
                    (m.description || '').toLowerCase().includes(q)
                  );
                }
                return true;
              });

              return (
                <section
                  key={course.id}
                  className="rounded-xl border border-slate-200 bg-white p-5"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <p className="font-mono text-xs font-bold text-[#A87E15]">
                        {course.course_code} · {course.units} Units · {course.semester}
                      </p>
                      <h2 className="mt-0.5 font-display text-base font-semibold text-[#0B1F3A]">
                        {course.course_title}
                      </h2>
                    </div>
                    <span className="text-xs font-medium text-slate-500 tabular-nums">
                      {items.length} {items.length === 1 ? 'File' : 'Files'}
                    </span>
                  </div>

                  {items.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-400">
                      No {emptyNoun} uploaded under {course.course_code} yet.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/70">
                      {items.map((mat) => (
                        <div
                          key={mat.id}
                          className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                              <span className="font-semibold text-[#A87E15]">
                                {formatMaterialTypeLabel(mat.material_type)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">{mat.file_name}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{formatBytes(mat.file_size_bytes)}</span>
                              <span aria-hidden="true">·</span>
                              <time dateTime={mat.created_at} className="tabular-nums">
                                {new Date(mat.created_at).toLocaleDateString('en-NG', {
                                  year: 'numeric',
                                  month: 'short',
                                  day: 'numeric',
                                })}
                              </time>
                            </div>
                            <p className="mt-1 text-sm font-medium text-[#0B1F3A]">{mat.title}</p>
                            {mat.description && (
                              <p className="mt-0.5 text-xs text-slate-600">{mat.description}</p>
                            )}
                          </div>

                          {isSafeHttpUrl(mat.signed_url) ? (
                            <a
                              href={mat.signed_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#0B1F3A] px-3.5 text-xs font-semibold text-white hover:bg-[#132E53] whitespace-nowrap"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              Open / Download
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <span className="text-xs text-slate-400">Link temporarily unavailable</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto flex max-w-7xl flex-col lg:flex-row">
        <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
          <div className="flex h-full flex-col justify-between p-5">
            <div>
              <p className="px-3 text-xs font-semibold text-[#A87E15]">Student Portal</p>
              <p className="mt-1 px-3 font-display text-base font-bold text-[#0B1F3A]">
                {user.firstName} {user.surname}
              </p>
              <p className="px-3 font-mono text-xs text-slate-500">{user.matricNumber}</p>

              <nav aria-label="Student sidebar" className="mt-6 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors ${
                        active ? 'bg-[#0B1F3A] text-white' : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="mt-8 flex h-10 w-full items-center gap-2.5 rounded-lg border border-slate-200 px-3 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </aside>

        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
          <div className="mb-6 flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-medium text-[#A87E15]">
                Welcome back, {profile?.first_name || user.firstName}
              </p>
              <h1 className="font-display text-xl font-bold text-[#0B1F3A] sm:text-2xl">
                {navItems.find((i) => i.id === section)?.label}
              </h1>
            </div>

            <button
              type="button"
              onClick={() => setSidebarOpen((p) => !p)}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 lg:hidden"
            >
              {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              Menu
            </button>
          </div>

          {sidebarOpen && (
            <div className="mb-6 rounded-xl border border-slate-200 bg-white p-3 lg:hidden">
              <div className="flex flex-col gap-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setSidebarOpen(false);
                      }}
                      className={`flex h-11 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium ${
                        section === item.id
                          ? 'bg-[#0B1F3A] text-white'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-1 flex h-11 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </button>
              </div>
            </div>
          )}

          {/* Student Identity Summary Strip */}
          <div className="mb-6 grid grid-cols-1 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
            <div className="p-4">
              <p className="text-xs text-slate-500">Full Name</p>
              <p className="mt-1 text-sm font-semibold text-[#0B1F3A]">
                {profile
                  ? `${profile.first_name}${profile.other_names ? ` ${profile.other_names}` : ''} ${profile.surname}`
                  : `${user.firstName} ${user.surname}`}
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-slate-500">Matriculation Number</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1F3A]">
                {profile?.matric_number || user.matricNumber}
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-slate-500">Department &amp; Level</p>
              <p className="mt-1 text-sm font-semibold text-[#0B1F3A]">
                {profile?.department || 'Civil & Construction Engineering'} · {profile?.level || 100}L
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-slate-500">Account Status</p>
              <p className="mt-1 text-sm font-semibold text-emerald-700">
                {profile?.activation_status || 'ACTIVATED'} · {profile?.payment_status || 'PAID'}
              </p>
            </div>
          </div>

          {error && (
            <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              {error}
            </div>
          )}

          {section === 'announcements' && (
            <div className="space-y-4">
              {loading ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                  Loading announcements...
                </div>
              ) : !data || data.announcements.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                  No announcements published yet.
                </div>
              ) : (
                data.announcements.map((a) => (
                  <article key={a.id} className="rounded-xl border border-slate-200 bg-white p-6">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="capitalize font-medium text-[#A87E15]">{a.category}</span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={a.published_at}>
                        {new Date(a.published_at).toLocaleDateString('en-NG', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })}
                      </time>
                      {a.is_pinned && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#0B1F3A]">Pinned</span>
                        </>
                      )}
                    </div>
                    <h2 className="mt-2 font-display text-lg font-semibold text-[#0B1F3A]">
                      {a.title}
                    </h2>
                    <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                      {a.body}
                    </p>
                    <AnnouncementMediaPreview
                      mediaType={a.media_type}
                      mediaUrl={a.media_signed_url || a.external_media_url}
                      title={a.title}
                      fileName={a.media_file_name}
                    />
                  </article>
                ))
              )}
            </div>
          )}

          {(section === 'lecture-timetable' ||
            section === 'practical-timetable' ||
            section === 'university-notices') && (
            <div className="space-y-4">
              {loading ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                  Loading schedule...
                </div>
              ) : (
                (() => {
                  const allEntries = data?.timetables || [];
                  const filteredEntries = allEntries.filter((entry) => {
                    if (section === 'lecture-timetable') return entry.schedule_type === 'lecture';
                    if (section === 'practical-timetable') {
                      return entry.schedule_type === 'practical';
                    }
                    return (
                      entry.schedule_type === 'university_timetable' ||
                      entry.schedule_type === 'exam' ||
                      entry.schedule_type === 'lecturer_notice'
                    );
                  });

                  if (filteredEntries.length === 0) {
                    return (
                      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                        No entries published in this section yet. Check back once your class
                        administration posts updates.
                      </div>
                    );
                  }

                  return (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      {filteredEntries.map((item) => (
                        <article
                          key={item.id}
                          className="rounded-xl border border-slate-200 bg-white p-5"
                        >
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-semibold text-[#A87E15]">
                              {formatScheduleTypeLabel(item.schedule_type)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-[#0B1F3A]">
                              {item.course_code}
                            </span>
                          </div>
                          <h2 className="mt-1.5 font-display text-base font-semibold text-[#0B1F3A]">
                            {item.title || item.course_title}
                          </h2>
                          {item.title && item.course_title && item.title !== item.course_title && (
                            <p className="mt-0.5 text-xs font-medium text-slate-700">
                              {item.course_title}
                            </p>
                          )}
                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                            <span>Lecturer / Office: {item.lecturer_name}</span>
                            <span>Venue: {item.venue}</span>
                            <span>
                              {item.day_of_week}
                              {item.start_time && item.start_time !== '—'
                                ? ` · ${item.start_time} – ${item.end_time}`
                                : ''}
                              {item.specific_date ? ` (${item.specific_date})` : ''}
                            </span>
                          </div>
                          {item.notes && (
                            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                              {item.notes}
                            </p>
                          )}
                          <TimetableAttachmentPreview
                            url={item.attachment_signed_url}
                            mimeType={item.attachment_mime_type}
                            fileName={item.attachment_file_name}
                            title={item.title || item.course_title}
                          />
                        </article>
                      ))}
                    </div>
                  );
                })()
              )}
            </div>
          )}

          {section === 'materials' && renderMaterialSection('note', 'lecture notes')}
          {section === 'past-questions' && renderMaterialSection('past_question', 'past questions')}
          {section === 'handouts' && renderMaterialSection('handout', 'handouts & lab manuals')}

          {section === 'media' && (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#0B1F3A]">
                    Verified Departmental Events, Posters &amp; Orientation Media
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Served via private student storage links exclusively for verified cohort members.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'events', label: 'Events' },
                      { id: 'posters', label: 'Posters' },
                      { id: 'orientation', label: 'Orientation' },
                      { id: 'laboratory', label: 'Lab' },
                      { id: 'departmental', label: 'Departmental' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setMediaCategoryFilter(tab.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        mediaCategoryFilter === tab.id
                          ? 'bg-white text-[#0B1F3A] shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {loading ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                  Loading Departmental Media Centre...
                </div>
              ) : (() => {
                  const visibleMedia = mediaItems.filter(
                    (m) => mediaCategoryFilter === 'ALL' || m.category === mediaCategoryFilter,
                  );
                  if (visibleMedia.length === 0) {
                    return (
                      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                        No departmental photos, posters, or orientation videos have been published in
                        this category yet.
                      </div>
                    );
                  }
                  return (
                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                      {visibleMedia.map((item) => {
                        const previewUrl = item.media_signed_url || item.external_media_url;
                        const isPdfPoster = item.mime_type === 'application/pdf';
                        return (
                          <article
                            key={item.id}
                            className="rounded-xl border border-slate-200 bg-white p-5"
                          >
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span className="font-semibold text-[#A87E15]">
                                {formatMediaCategoryLabel(item.category)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="capitalize">{item.media_type}</span>
                              <span aria-hidden="true">·</span>
                              <time dateTime={item.created_at} className="tabular-nums">
                                {new Date(item.created_at).toLocaleDateString('en-NG', {
                                  year: 'numeric',
                                  month: 'short',
                                  day: 'numeric',
                                })}
                              </time>
                            </div>
                            <h3 className="mt-2 font-display text-base font-semibold text-[#0B1F3A]">
                              {item.title}
                            </h3>
                            {item.description && (
                              <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                                {item.description}
                              </p>
                            )}
                            {isPdfPoster ? (
                              <TimetableAttachmentPreview
                                url={previewUrl}
                                mimeType={item.mime_type}
                                fileName={item.file_name || `${item.title}.pdf`}
                                title={item.title}
                              />
                            ) : (
                              <AnnouncementMediaPreview
                                mediaType={item.media_type === 'video' ? 'video' : 'image'}
                                mediaUrl={previewUrl}
                                title={item.title}
                                fileName={item.file_name}
                              />
                            )}
                          </article>
                        );
                      })}
                    </div>
                  );
                })()}
            </div>
          )}

          {section === 'academic-info' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {courses.map((course) => {
                const counts = materialCountByCourse.get(course.id) || {
                  notes: 0,
                  handouts: 0,
                  pastQuestions: 0,
                };
                return (
                  <div
                    key={course.id}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
                  >
                    <div>
                      <p className="font-mono text-xs font-semibold text-[#A87E15]">
                        {course.course_code} · {course.units} Units · {course.semester}
                      </p>
                      <h3 className="mt-1 font-display text-base font-semibold text-[#0B1F3A]">
                        {course.course_title}
                      </h3>
                      {course.description && (
                        <p className="mt-2 text-sm text-slate-600">{course.description}</p>
                      )}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <p className="text-xs text-slate-500 tabular-nums">
                        {counts.notes} Notes · {counts.handouts} Handouts · {counts.pastQuestions}{' '}
                        Past Qs
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCourseId(course.id);
                          setSection('materials');
                        }}
                        className="text-xs font-semibold text-[#0B1F3A] hover:underline"
                      >
                        Browse Materials →
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {section === 'support' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="font-display text-lg font-semibold text-[#0B1F3A]">
                100-Level Class Support Desk
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                Email:{' '}
                <span className="font-mono text-[#0B1F3A]">
                  {data?.support?.support_email || 'cce100.support@example.edu.ng'}
                </span>
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Desk:{' '}
                <span className="text-[#0B1F3A]">
                  {data?.support?.support_office || 'CCE 100-Level Class Representative Desk'}
                </span>
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
