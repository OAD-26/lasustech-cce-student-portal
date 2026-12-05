import {
  ArrowRight,
  BookOpen,
  Building2,
  Calendar,
  Compass,
  Lock,
  Mail,
  MapPin,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import type { PortalRoute, PublicOverview, TimetableScheduleType } from '../types/portal.ts';
import { formatMediaCategoryLabel } from './AdminMediaCenterPanel.tsx';
import { formatScheduleTypeLabel } from './AdminTimetablesPanel.tsx';
import { AnnouncementMediaPreview, TimetableAttachmentPreview } from './MediaPreview.tsx';

interface PublicHomePageProps {
  overview: PublicOverview | null;
  loading: boolean;
  onNavigate: (route: PortalRoute, sectionId?: string) => void;
}

function formatDate(dateString: string) {
  try {
    return new Intl.DateTimeFormat('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(dateString));
  } catch {
    return dateString;
  }
}

export function PublicHomePage({
  overview,
  loading,
  onNavigate,
}: PublicHomePageProps) {
  const [heroImgError, setHeroImgError] = useState(false);
  const [labImgError, setLabImgError] = useState(false);
  const [timetableFilter, setTimetableFilter] = useState<'ALL' | TimetableScheduleType>('ALL');

  const supportEmail = overview?.settings?.support_email || 'cce100.support@example.edu.ng';
  const supportOffice =
    overview?.settings?.support_office ||
    'CCE 100-Level Class Representative Desk, Faculty of Engineering Complex';

  return (
    <main className="bg-white text-slate-900">
      {/* Hero Section */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-20">
          <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left Column */}
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-sm font-medium text-[#A87E15]">
                Civil &amp; Construction Engineering Department · 100 Level
              </p>
              <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-[#0B1F3A] text-balance sm:text-4xl lg:text-5xl lg:leading-[1.12]">
                LASUSTECH CCE Student Portal
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
                A dedicated student-run academic hub for 100-level Civil &amp; Construction
                Engineering students at Lagos State University of Science and Technology. Access
                verified lecture notes, timetables, practical schedules, past questions, and
                departmental updates in one organized workspace.
              </p>

              {/* Primary CTA + Secondary Action */}
              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onNavigate('student-activate')}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C59B27]"
                >
                  Activate Student Account
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('student-login')}
                  className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-5 text-sm font-semibold text-[#0B1F3A] hover:bg-slate-50 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B1F3A]"
                >
                  Student Login
                </button>
              </div>

              <p className="mt-5 text-xs leading-relaxed text-slate-500">
                Note: This is a student-managed departmental initiative for 100-level academic
                coordination and is not the official LASUSTECH university website.
              </p>
            </div>

            {/* Right Column: Stretched Architectural Campus Visual */}
            <div className="lg:col-span-6">
              <div className="relative h-64 w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 sm:h-80 lg:h-full lg:min-h-[380px]">
                {!heroImgError ? (
                  <img
                    src="/src/assets/images/hero_campus_courtyard_1795948326214.jpg"
                    alt="Modern university engineering building and student courtyard at golden hour"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgError(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#0B1F3A] to-[#1D4173] p-8 text-center text-white">
                    <Building2 className="h-12 w-12 text-[#D9B44A]" />
                    <p className="mt-3 font-display text-lg font-semibold">
                      Civil &amp; Construction Engineering
                    </p>
                    <p className="mt-1 text-sm text-slate-200">LASUSTECH · 100 Level Portal</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 4-Column Overview Strip Below Hero */}
          <div className="mt-12 grid grid-cols-1 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-slate-50/70 sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
            <div className="p-6">
              <p className="text-xs font-medium text-slate-500">Academic Scope</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#0B1F3A] tabular-nums">
                100 Level
              </p>
              <p className="mt-1 text-sm text-slate-600">Initial cohort access</p>
            </div>
            <div className="p-6">
              <p className="text-xs font-medium text-slate-500">Core Curriculum</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#0B1F3A] tabular-nums">
                CEE · PHY · COS · MTH
              </p>
              <p className="mt-1 text-sm text-slate-600">Organized by course code</p>
            </div>
            <div className="p-6">
              <p className="text-xs font-medium text-slate-500">Access Policy</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#0B1F3A]">
                Code-Verified
              </p>
              <p className="mt-1 text-sm text-slate-600">Approved registry only</p>
            </div>
            <div className="p-6">
              <p className="text-xs font-medium text-slate-500">Protected Storage</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#0B1F3A]">
                Private PDFs
              </p>
              <p className="mt-1 text-sm text-slate-600">Signed temporary links</p>
            </div>
          </div>
        </div>
      </section>

      {/* About the Department Section */}
      <section id="about" className="border-b border-slate-200 bg-slate-50/60 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="lg:col-span-5">
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                {!labImgError ? (
                  <img
                    src="/src/assets/images/dept_lab_structures_1795948311671.jpg"
                    alt="Civil and construction engineering laboratory with steel trusses and surveying equipment"
                    referrerPolicy="no-referrer"
                    onError={() => setLabImgError(true)}
                    className="aspect-[4/3] w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-[4/3] w-full flex-col items-center justify-center bg-slate-100 p-8 text-center">
                    <Compass className="h-10 w-10 text-[#0B1F3A]" />
                    <p className="mt-2 text-sm font-medium text-slate-700">
                      Engineering Materials &amp; Surveying Studio
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7">
              <p className="text-sm font-medium text-[#A87E15]">About the Department</p>
              <h2 className="mt-2 font-display text-2xl font-bold tracking-tight text-[#0B1F3A] text-balance sm:text-3xl">
                Built for Civil &amp; Construction Engineering foundations
              </h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600">
                First-year engineering requires staying on top of lecture notes, physics practical
                manuals, engineering mathematics problem sets, and sudden venue updates. This
                portal keeps verified class materials and official class notices in one structured
                space—so nothing important gets buried in chat threads.
              </p>

              <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center gap-2.5 text-[#0B1F3A]">
                    <BookOpen className="h-5 w-5 text-[#A87E15]" />
                    <h3 className="font-display text-base font-semibold">
                      Course Library &amp; Past Questions
                    </h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    Handouts, lecture slides, and past exam papers neatly grouped under CEE 101,
                    MTH 101/103, PHY 101/103/107, CHM 107, COS 101/107, GET 101, GST 111, and YOR 101.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center gap-2.5 text-[#0B1F3A]">
                    <Calendar className="h-5 w-5 text-[#A87E15]" />
                    <h3 className="font-display text-base font-semibold">
                      Lecture &amp; Practical Timetables
                    </h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    Up-to-date lecture slots, laboratory group schedules, lecturers, and venue
                    assignments managed by class admins.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center gap-2.5 text-[#0B1F3A]">
                    <ShieldCheck className="h-5 w-5 text-[#A87E15]" />
                    <h3 className="font-display text-base font-semibold">
                      Administrator-Verified Onboarding
                    </h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    Only pre-registered 100-level CCE students whose class dues have been confirmed
                    receive a single-use activation code.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center gap-2.5 text-[#0B1F3A]">
                    <Lock className="h-5 w-5 text-[#A87E15]" />
                    <h3 className="font-display text-base font-semibold">
                      Protected Student Privacy
                    </h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    Public visitors cannot view student lists, matriculation numbers, payment
                    records, or private departmental files.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Latest Public Announcements Section */}
      <section id="announcements" className="border-b border-slate-200 bg-white py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-medium text-[#A87E15]">Public Notice Board</p>
              <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-[#0B1F3A] sm:text-3xl">
                Latest Public Announcements
              </h2>
            </div>
            <p className="text-sm text-slate-500">
              Internal class notices are visible after student sign-in.
            </p>
          </div>

          <div className="mt-8">
            {loading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {[1, 2].map((item) => (
                  <div
                    key={item}
                    className="h-36 animate-pulse rounded-xl border border-slate-200 bg-slate-50 p-6"
                  />
                ))}
              </div>
            ) : !overview?.connected || !overview?.schemaReady ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-8 text-center">
                <Calendar className="mx-auto h-8 w-8 text-[#0B1F3A]" />
                <h3 className="mt-3 font-display text-lg font-semibold text-[#0B1F3A]">
                  Public announcements are currently unavailable
                </h3>
                <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600">
                  Departmental notices will appear here automatically once published by the
                  100-level class administration. Sign in or activate your student account to
                  view internal class updates.
                </p>
              </div>
            ) : overview.announcements.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-8 text-center">
                <p className="font-display text-base font-semibold text-[#0B1F3A]">
                  No public announcements published yet
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  Administrators can publish public orientation and registration notices from the
                  Admin Console.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {overview.announcements.map((item) => (
                  <article
                    key={item.id}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
                        <span className="capitalize text-[#A87E15]">{item.category}</span>
                        <span aria-hidden="true">·</span>
                        <time dateTime={item.published_at}>{formatDate(item.published_at)}</time>
                        {item.is_pinned && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#0B1F3A]">Pinned Notice</span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-2 font-display text-lg font-semibold text-[#0B1F3A]">
                        {item.title}
                      </h3>
                      <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                        {item.body}
                      </p>
                      <AnnouncementMediaPreview
                        mediaType={item.media_type}
                        mediaUrl={item.media_signed_url || item.external_media_url}
                        title={item.title}
                        fileName={item.media_file_name}
                      />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>

          {/* Public Timetables & Lecturer Notices (when marked Public by Admin) */}
          {overview?.connected &&
            overview?.schemaReady &&
            overview.timetables &&
            overview.timetables.length > 0 && (
              <div className="mt-12 border-t border-slate-200 pt-10">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <p className="text-sm font-medium text-[#A87E15]">
                      Academic Schedules &amp; Memos
                    </p>
                    <h3 className="mt-1 font-display text-xl font-bold tracking-tight text-[#0B1F3A] sm:text-2xl">
                      Timetables &amp; Lecturer Notices
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        { id: 'ALL', label: 'All' },
                        { id: 'lecture', label: 'Lectures' },
                        { id: 'practical', label: 'Practicals' },
                        { id: 'university_timetable', label: 'University TT' },
                        { id: 'exam', label: 'Exams' },
                        { id: 'lecturer_notice', label: 'Lecturer Notices' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setTimetableFilter(tab.id)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          timetableFilter === tab.id
                            ? 'bg-white text-[#0B1F3A] shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
                  {overview.timetables
                    .filter((t) => timetableFilter === 'ALL' || t.schedule_type === timetableFilter)
                    .map((item) => (
                      <article
                        key={item.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/50 p-5"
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
                        <h4 className="mt-1.5 font-display text-base font-semibold text-[#0B1F3A]">
                          {item.title || item.course_title}
                        </h4>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                          <span>{item.lecturer_name}</span>
                          <span>{item.venue}</span>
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
              </div>
            )}

          {/* Public Departmental Media Gallery (only items explicitly switched to Public by Admin) */}
          {overview?.connected &&
            overview?.schemaReady &&
            overview.publicMedia &&
            overview.publicMedia.length > 0 && (
              <div className="mt-12 border-t border-slate-200 pt-10">
                <div>
                  <p className="text-sm font-medium text-[#A87E15]">
                    Departmental Media Centre
                  </p>
                  <h3 className="mt-1 font-display text-xl font-bold tracking-tight text-[#0B1F3A] sm:text-2xl">
                    Verified Event Photos, Posters &amp; Orientation Media
                  </h3>
                </div>

                <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
                  {overview.publicMedia.map((item) => {
                    const previewUrl = item.media_signed_url || item.external_media_url;
                    const isPdfPoster = item.mime_type === 'application/pdf';
                    return (
                      <article
                        key={item.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/50 p-5"
                      >
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-[#A87E15]">
                            {formatMediaCategoryLabel(item.category)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{item.media_type}</span>
                          <span aria-hidden="true">·</span>
                          <time dateTime={item.created_at} className="tabular-nums">
                            {formatDate(item.created_at)}
                          </time>
                        </div>
                        <h4 className="mt-1.5 font-display text-base font-semibold text-[#0B1F3A]">
                          {item.title}
                        </h4>
                        {item.description && (
                          <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-slate-600">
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
                            compact
                          />
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
        </div>
      </section>

      {/* Contact & Support Section */}
      <section id="support" className="bg-slate-50/70 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <p className="text-sm font-medium text-[#A87E15]">Student Support</p>
              <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-[#0B1F3A] sm:text-3xl">
                Need help activating your account?
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                If your matriculation number is missing from the registry, your class dues status
                needs confirmation, or you forgot your password without a recovery email, reach out
                to the 100-level class administration desk.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:col-span-7">
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <Mail className="h-5 w-5 text-[#A87E15]" />
                <h3 className="mt-3 font-display text-base font-semibold text-[#0B1F3A]">
                  Departmental Portal Desk
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  For activation codes and account recovery requests
                </p>
                <p className="mt-3 font-mono text-xs text-[#0B1F3A] break-all">{supportEmail}</p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <MapPin className="h-5 w-5 text-[#A87E15]" />
                <h3 className="mt-3 font-display text-base font-semibold text-[#0B1F3A]">
                  In-Person Verification
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Present your class dues receipt to the administrator
                </p>
                <p className="mt-3 text-xs leading-relaxed text-[#0B1F3A]">{supportOffice}</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet University-Style Footer */}
      <footer className="border-t border-slate-200 bg-[#0B1F3A] text-slate-200">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
            <div>
              <p className="font-display text-base font-bold text-white">
                LASUSTECH CCE Student Portal
              </p>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                Civil &amp; Construction Engineering Department — 100 Level. Lagos State University
                of Science and Technology, Ikorodu, Lagos, Nigeria.
              </p>
            </div>

            <div>
              <p className="text-sm font-semibold text-white">Portal Access</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                <li>
                  <button
                    type="button"
                    onClick={() => onNavigate('student-activate')}
                    className="hover:text-white hover:underline underline-offset-4"
                  >
                    Student Account Activation
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onNavigate('student-login')}
                    className="hover:text-white hover:underline underline-offset-4"
                  >
                    Student Login
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onNavigate('admin-login')}
                    className="hover:text-white hover:underline underline-offset-4"
                  >
                    Administrator Console
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <p className="text-sm font-semibold text-white">Governance Disclaimer</p>
              <p className="mt-3 text-xs leading-relaxed text-slate-300">
                This platform is a student-run academic resource portal managed for the 100-level
                Civil &amp; Construction Engineering cohort. It does not replace official
                LASUSTECH university registration, admissions, or bursary portals.
              </p>
            </div>
          </div>

          <div className="mt-10 border-t border-white/15 pt-6 text-xs text-slate-400">
            <p>© {new Date().getFullYear()} LASUSTECH CCE 100-Level Student Portal.</p>
          </div>
        </div>
      </footer>
    </main>
  );
}
