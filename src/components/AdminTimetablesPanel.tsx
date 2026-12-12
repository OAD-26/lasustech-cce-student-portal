import {
  Calendar,
  Eye,
  EyeOff,
  FileText,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useToast } from '../context/ToastContext.tsx';
import type { TimetableNoticeRecord, TimetableScheduleType } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import {
  TimetableAttachmentPreview,
  uploadPortalMediaFile,
  type UploadedMediaRef,
} from './MediaPreview.tsx';

interface AdminTimetablesPanelProps {
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

const SCHEDULE_TYPE_META: {
  value: TimetableScheduleType;
  label: string;
  shortLabel: string;
}[] = [
  { value: 'lecture', label: 'Department Lecture Timetable', shortLabel: 'Lectures' },
  { value: 'practical', label: 'Practical / Lab Schedule', shortLabel: 'Practicals' },
  { value: 'university_timetable', label: 'University General Timetable', shortLabel: 'University TT' },
  { value: 'exam', label: 'Examination / Test Schedule', shortLabel: 'Exams' },
  { value: 'lecturer_notice', label: 'Lecturer Notice & Academic Memo', shortLabel: 'Lecturer Notices' },
];

const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'All Week / General',
];

export function formatScheduleTypeLabel(type: TimetableScheduleType): string {
  return SCHEDULE_TYPE_META.find((m) => m.value === type)?.label || type;
}

export function AdminTimetablesPanel({ authFetch }: AdminTimetablesPanelProps) {
  const { showToast } = useToast();

  const [items, setItems] = useState<TimetableNoticeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'ALL' | TimetableScheduleType>('ALL');
  const [schemaUpgraded, setSchemaUpgraded] = useState(true);

  // Composer form
  const [scheduleType, setScheduleType] = useState<TimetableScheduleType>('lecture');
  const [title, setTitle] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [courseTitle, setCourseTitle] = useState('');
  const [lecturerName, setLecturerName] = useState('');
  const [venue, setVenue] = useState('');
  const [dayOfWeek, setDayOfWeek] = useState('Monday');
  const [startTime, setStartTime] = useState('08:00 AM');
  const [endTime, setEndTime] = useState('10:00 AM');
  const [specificDate, setSpecificDate] = useState('');
  const [notes, setNotes] = useState('');
  const [isPublic, setIsPublic] = useState(true);

  const [uploadingFile, setUploadingFile] = useState(false);
  const [attachment, setAttachment] = useState<UploadedMediaRef | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCourseCode, setEditCourseCode] = useState('');
  const [editCourseTitle, setEditCourseTitle] = useState('');
  const [editLecturer, setEditLecturer] = useState('');
  const [editVenue, setEditVenue] = useState('');
  const [editDay, setEditDay] = useState('Monday');
  const [editStartTime, setEditStartTime] = useState('');
  const [editEndTime, setEditEndTime] = useState('');
  const [editSpecificDate, setEditSpecificDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editIsPublic, setEditIsPublic] = useState(true);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authFetch('/api/admin/timetables');
      const parsed = await readApiResponse<{
        items?: TimetableNoticeRecord[];
        schemaUpgraded?: boolean;
      }>(response);

      if (!parsed.ok || !parsed.data) {
        showToast('Could not load timetables & notices', 'error', parsed.error || undefined);
        return;
      }

      setItems(parsed.data.items || []);
      setSchemaUpgraded(parsed.data.schemaUpgraded !== false);
    } catch (err) {
      logClientError('admin-timetables', 'LOAD_FAILED', err);
      showToast('Network error loading timetables', 'error');
    } finally {
      setLoading(false);
    }
  }, [authFetch, showToast]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  const handleAttachmentChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingFile(true);
    try {
      const uploaded = await uploadPortalMediaFile(authFetch, file, 'student-media');
      setAttachment(uploaded);
      showToast('Document attached', 'success', `${uploaded.fileName} is ready.`);
    } catch (err) {
      logClientError('admin-timetables', 'ATTACHMENT_UPLOAD_FAILED', err, {
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      });
      showToast(
        'Upload failed',
        'error',
        err instanceof Error ? err.message : 'Unable to upload attachment.',
      );
    } finally {
      setUploadingFile(false);
    }
  };

  const resetForm = () => {
    setTitle('');
    setCourseCode('');
    setCourseTitle('');
    setLecturerName('');
    setVenue('');
    setDayOfWeek('Monday');
    setStartTime('08:00 AM');
    setEndTime('10:00 AM');
    setSpecificDate('');
    setNotes('');
    setAttachment(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const response = await authFetch('/api/admin/timetables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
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
          attachmentBucket: attachment?.bucket || null,
          attachmentPath: attachment?.path || null,
          attachmentMimeType: attachment?.mimeType || null,
          attachmentFileName: attachment?.fileName || null,
        }),
      });

      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not save entry', 'error', parsed.error || undefined);
        return;
      }

      showToast(
        'Timetable / Notice saved',
        'success',
        isPublic
          ? 'Published to Public Portal and Student Dashboard.'
          : 'Published to Student Dashboard.',
      );
      resetForm();
      await loadItems();
    } catch (err) {
      logClientError('admin-timetables', 'CREATE_FAILED', err);
      showToast('Network error saving timetable/notice', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTogglePublic = async (item: TimetableNoticeRecord) => {
    setBusyId(item.id);
    try {
      const response = await authFetch(`/api/admin/timetables/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublic: !item.is_public }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not update visibility', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        !item.is_public ? 'Shown on public portal' : 'Restricted to students only',
        'info',
      );
      await loadItems();
    } catch (err) {
      logClientError('admin-timetables', 'TOGGLE_PUBLIC_FAILED', err);
      showToast('Network error updating entry', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleStartEdit = (item: TimetableNoticeRecord) => {
    setEditingId(item.id);
    setEditTitle(item.title || '');
    setEditCourseCode(item.course_code || '');
    setEditCourseTitle(item.course_title || '');
    setEditLecturer(item.lecturer_name || '');
    setEditVenue(item.venue || '');
    setEditDay(item.day_of_week || 'Monday');
    setEditStartTime(item.start_time || '');
    setEditEndTime(item.end_time || '');
    setEditSpecificDate(item.specific_date || '');
    setEditNotes(item.notes || '');
    setEditIsPublic(item.is_public);
  };

  const handleSaveEdit = async (itemId: string) => {
    setBusyId(itemId);
    try {
      const response = await authFetch(`/api/admin/timetables/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: editTitle.trim() || null,
          courseCode: editCourseCode.trim(),
          courseTitle: editCourseTitle.trim(),
          lecturerName: editLecturer.trim(),
          venue: editVenue.trim(),
          dayOfWeek: editDay,
          startTime: editStartTime.trim(),
          endTime: editEndTime.trim(),
          specificDate: editSpecificDate.trim() || null,
          notes: editNotes.trim() || null,
          isPublic: editIsPublic,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not update entry', 'error', parsed.error || undefined);
        return;
      }
      showToast('Timetable / Notice updated', 'success');
      setEditingId(null);
      await loadItems();
    } catch (err) {
      logClientError('admin-timetables', 'EDIT_FAILED', err, { itemId });
      showToast('Network error updating entry', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: TimetableNoticeRecord) => {
    setBusyId(item.id);
    try {
      const response = await authFetch(`/api/admin/timetables/${item.id}`, {
        method: 'DELETE',
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Delete failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Entry deleted', 'info');
      if (editingId === item.id) setEditingId(null);
      await loadItems();
    } catch (err) {
      logClientError('admin-timetables', 'DELETE_FAILED', err);
      showToast('Network error deleting entry', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const isNoticeLike = scheduleType === 'lecturer_notice' || scheduleType === 'university_timetable';
  const filtered = filter === 'ALL' ? items : items.filter((item) => item.schedule_type === filter);

  return (
    <div className="space-y-6">
      {!schemaUpgraded && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
          <p className="font-semibold">
            Optional SQL Upgrade Available (004_announcements_media_and_timetables.sql)
          </p>
          <p className="mt-1">
            Lecture timetables, university timetables, exam schedules, and lecturer notices are
            active now using compatibility storage. Run Upgrade SQL (004) in{' '}
            <strong>Environment &amp; Setup</strong> when ready to store them natively in the
            upgraded timetables table.
          </p>
        </div>
      )}

      {/* Add Timetable / University Timetable / Lecturer Notice Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center gap-2 text-[#0B1F3A]">
          <Calendar className="h-5 w-5 text-[#A87E15]" />
          <h2 className="font-display text-base font-semibold">
            Add Timetable, University Schedule, or Lecturer Notice
          </h2>
        </div>
        <p className="mt-1 text-xs text-slate-600">
          Post 100L lecture/practical slots, upload the University general timetable PDF/image,
          or publish direct notices from lecturers and course coordinators.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {/* Category Selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-700">Entry Type</label>
            <div className="mt-1.5 flex flex-wrap gap-1.5 rounded-lg bg-slate-100 p-1">
              {SCHEDULE_TYPE_META.map((meta) => (
                <button
                  key={meta.value}
                  type="button"
                  onClick={() => setScheduleType(meta.value)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    scheduleType === meta.value
                      ? 'bg-white text-[#0B1F3A] shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {meta.shortLabel}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="tt-title" className="block text-xs font-semibold text-slate-700">
                {scheduleType === 'lecturer_notice'
                  ? 'Notice Subject / Heading'
                  : scheduleType === 'university_timetable'
                    ? 'University Timetable Title'
                    : 'Optional Headline'}
              </label>
              <input
                id="tt-title"
                type="text"
                required={isNoticeLike}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  scheduleType === 'lecturer_notice'
                    ? 'e.g. No CEE 101 Class on Friday'
                    : scheduleType === 'university_timetable'
                      ? 'e.g. 2026/2027 First Semester Harmonic Timetable'
                      : 'Optional label'
                }
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tt-code" className="block text-xs font-semibold text-slate-700">
                Course Code {isNoticeLike ? '(or UNIV / GENERAL)' : ''}
              </label>
              <input
                id="tt-code"
                type="text"
                required={!isNoticeLike}
                value={courseCode}
                onChange={(e) => setCourseCode(e.target.value)}
                placeholder={scheduleType === 'university_timetable' ? 'UNIV / GNS' : 'CEE 101'}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm uppercase focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tt-ctitle" className="block text-xs font-semibold text-slate-700">
                Course Title / Scope
              </label>
              <input
                id="tt-ctitle"
                type="text"
                required={!isNoticeLike}
                value={courseTitle}
                onChange={(e) => setCourseTitle(e.target.value)}
                placeholder="Introduction to Civil Engineering"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="tt-lecturer" className="block text-xs font-semibold text-slate-700">
                Lecturer / Issuing Office
              </label>
              <input
                id="tt-lecturer"
                type="text"
                required={scheduleType === 'lecturer_notice'}
                value={lecturerName}
                onChange={(e) => setLecturerName(e.target.value)}
                placeholder="Engr. Dr. Adewale"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tt-venue" className="block text-xs font-semibold text-slate-700">
                Venue / Lecture Hall
              </label>
              <input
                id="tt-venue"
                type="text"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="Engineering Lecture Theatre 1"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tt-day" className="block text-xs font-semibold text-slate-700">
                Day of Week
              </label>
              <select
                id="tt-day"
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(e.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                {DAYS_OF_WEEK.map((day) => (
                  <option key={day} value={day}>
                    {day}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tt-date" className="block text-xs font-semibold text-slate-700">
                Specific Date (Optional)
              </label>
              <input
                id="tt-date"
                type="date"
                value={specificDate}
                onChange={(e) => setSpecificDate(e.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="tt-start" className="block text-xs font-semibold text-slate-700">
                Start Time
              </label>
              <input
                id="tt-start"
                type="text"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                placeholder="08:00 AM"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tt-end" className="block text-xs font-semibold text-slate-700">
                End Time
              </label>
              <input
                id="tt-end"
                type="text"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                placeholder="10:00 AM"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="tt-notes" className="block text-xs font-semibold text-slate-700">
              Notice Details / Instructions (Optional)
            </label>
            <textarea
              id="tt-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Include lab group instructions, lecturer assignments, rescheduled time, or general remarks..."
              className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          {/* Optional File Attachment (PDF / Image Timetable or Memo) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold text-[#0B1F3A]">
              Attach Timetable Sheet or Memo Document (Optional — PDF, Image, or Video)
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50">
                <Upload className="h-3.5 w-3.5 text-[#A87E15]" />
                <span>{uploadingFile ? 'Uploading...' : 'Choose PDF / Image File'}</span>
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/webp,image/gif,video/mp4"
                  disabled={uploadingFile}
                  onChange={handleAttachmentChange}
                  className="sr-only"
                />
              </label>

              {attachment && (
                <div className="flex items-center gap-2 text-xs text-emerald-700">
                  <FileText className="h-3.5 w-3.5" />
                  <span className="font-semibold">{attachment.fileName}</span>
                  <button
                    type="button"
                    onClick={() => setAttachment(null)}
                    className="text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>
              Also show on the Public Portal homepage (unchecked = signed-in students only)
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting || uploadingFile}
            className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60 whitespace-nowrap"
          >
            {submitting ? 'Saving...' : 'Save Timetable / Notice'}
          </button>
        </form>
      </section>

      {/* Saved Timetables & Lecturer Notices List */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
              Timetables &amp; Academic Notices ({items.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Includes department lectures, practical labs, university timetables, exams, and lecturer notices.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setFilter('ALL')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  filter === 'ALL'
                    ? 'bg-white text-[#0B1F3A] shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All
              </button>
              {SCHEDULE_TYPE_META.map((meta) => (
                <button
                  key={meta.value}
                  type="button"
                  onClick={() => setFilter(meta.value)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    filter === meta.value
                      ? 'bg-white text-[#0B1F3A] shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {meta.shortLabel}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={loadItems}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading timetables &amp; notices...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No entries found under this category yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filtered.map((item) => {
              const isEditing = editingId === item.id;
              return (
                <article key={item.id} className="p-5 sm:p-6">
                  {isEditing ? (
                    <div className="rounded-xl border border-[#0B1F3A]/20 bg-slate-50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-[#0B1F3A]">
                          Edit {formatScheduleTypeLabel(item.schedule_type)}
                        </p>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Headline / Notice Title
                          </label>
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Course Code
                          </label>
                          <input
                            type="text"
                            value={editCourseCode}
                            onChange={(e) => setEditCourseCode(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs uppercase"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Course Title / Scope
                          </label>
                          <input
                            type="text"
                            value={editCourseTitle}
                            onChange={(e) => setEditCourseTitle(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Lecturer / Office
                          </label>
                          <input
                            type="text"
                            value={editLecturer}
                            onChange={(e) => setEditLecturer(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Venue
                          </label>
                          <input
                            type="text"
                            value={editVenue}
                            onChange={(e) => setEditVenue(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Day of Week
                          </label>
                          <select
                            value={editDay}
                            onChange={(e) => setEditDay(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          >
                            {DAYS_OF_WEEK.map((day) => (
                              <option key={day} value={day}>
                                {day}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Specific Date
                          </label>
                          <input
                            type="date"
                            value={editSpecificDate}
                            onChange={(e) => setEditSpecificDate(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Start Time
                          </label>
                          <input
                            type="text"
                            value={editStartTime}
                            onChange={(e) => setEditStartTime(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            End Time
                          </label>
                          <input
                            type="text"
                            value={editEndTime}
                            onChange={(e) => setEditEndTime(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700">
                          Notes / Instructions
                        </label>
                        <textarea
                          rows={2}
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white p-2.5 text-xs"
                        />
                      </div>

                      <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
                        <input
                          type="checkbox"
                          checked={editIsPublic}
                          onChange={(e) => setEditIsPublic(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        <span>Show on Public Portal homepage</span>
                      </label>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleSaveEdit(item.id)}
                          className="inline-flex h-8 items-center rounded-md bg-[#0B1F3A] px-3 text-xs font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                        >
                          {busyId === item.id ? 'Saving...' : 'Save Changes'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-[#A87E15]">
                            {formatScheduleTypeLabel(item.schedule_type)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-semibold text-[#0B1F3A]">
                            {item.course_code}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              item.is_public ? 'text-emerald-700' : 'text-slate-600'
                            }`}
                          >
                            {item.is_public ? 'Public + Students' : 'Students Only'}
                          </span>
                        </div>

                        <h3 className="mt-1.5 font-display text-base font-semibold text-[#0B1F3A]">
                          {item.title || item.course_title}
                        </h3>
                        {item.title && item.course_title && item.title !== item.course_title && (
                          <p className="mt-0.5 text-xs font-medium text-slate-700">{item.course_title}</p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                          <span>Lecturer / Office: {item.lecturer_name}</span>
                          <span>Venue: {item.venue}</span>
                          <span>
                            Schedule: {item.day_of_week}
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
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleStartEdit(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleTogglePublic(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {item.is_public ? (
                            <>
                              <EyeOff className="h-3.5 w-3.5" />
                              Students Only
                            </>
                          ) : (
                            <>
                              <Eye className="h-3.5 w-3.5" />
                              Show Public
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleDelete(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 px-2.5 text-xs font-medium text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
