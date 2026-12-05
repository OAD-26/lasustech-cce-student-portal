import {
  BookOpen,
  Calendar,
  FileText,
  GraduationCap,
  HelpCircle,
  Image as ImageIcon,
  Info,
  LogOut,
  Megaphone,
  Menu,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import type { PortalRoute, StudentDashboardData } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import { formatScheduleTypeLabel } from './AdminTimetablesPanel.tsx';
import { AnnouncementMediaPreview, TimetableAttachmentPreview } from './MediaPreview.tsx';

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

export function StudentDashboardPage({ onNavigate }: StudentDashboardPageProps) {
  const { user, authFetch, signOut } = useAuth();
  const { showToast } = useToast();

  const [section, setSection] = useState<StudentSection>('announcements');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<StudentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

          {section === 'academic-info' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {(data?.courses || []).map((course) => (
                <div key={course.id} className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="font-mono text-xs font-semibold text-[#A87E15]">
                    {course.course_code} · {course.units} Units
                  </p>
                  <h3 className="mt-1 font-display text-base font-semibold text-[#0B1F3A]">
                    {course.course_title}
                  </h3>
                  <p className="mt-2 text-sm text-slate-600">{course.description}</p>
                </div>
              ))}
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

          {section !== 'announcements' &&
            section !== 'lecture-timetable' &&
            section !== 'practical-timetable' &&
            section !== 'university-notices' &&
            section !== 'academic-info' &&
            section !== 'support' && (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
                <p className="font-display text-base font-semibold text-[#0B1F3A]">
                  Scheduled for Phase 4
                </p>
                <p className="mt-2 text-sm text-slate-600">
                  Your account is verified and active. Course materials, past questions, and the
                  media library will appear here as Phase 4 is rolled out.
                </p>
              </div>
            )}
        </main>
      </div>
    </div>
  );
}
