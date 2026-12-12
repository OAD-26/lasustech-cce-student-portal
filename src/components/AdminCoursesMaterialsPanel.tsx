import {
  BookOpen,
  ExternalLink,
  FileText,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useToast } from '../context/ToastContext.tsx';
import type { CourseMaterialRecord, CourseMaterialType, CourseRecord } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import { isSafeHttpUrl, uploadPortalMediaFile, type UploadedMediaRef } from './MediaPreview.tsx';

interface AdminCoursesMaterialsPanelProps {
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onStatsChanged?: () => void;
}

const MATERIAL_TYPE_LABELS: Record<CourseMaterialType, string> = {
  note: 'Lecture Note',
  handout: 'Handout / Manual',
  past_question: 'Past Question',
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMaterialTypeLabel(type: CourseMaterialType): string {
  return MATERIAL_TYPE_LABELS[type] || 'Material';
}

export function AdminCoursesMaterialsPanel({
  authFetch,
  onStatsChanged,
}: AdminCoursesMaterialsPanelProps) {
  const { showToast } = useToast();
  const uploadSectionRef = useRef<HTMLElement | null>(null);

  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [materials, setMaterials] = useState<CourseMaterialRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Add Course toggle + fields
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [newCourseCode, setNewCourseCode] = useState('');
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseUnits, setNewCourseUnits] = useState('2');
  const [newCourseSemester, setNewCourseSemester] = useState('First Semester');
  const [newCourseLevel, setNewCourseLevel] = useState('100');
  const [newCourseDesc, setNewCourseDesc] = useState('');
  const [creatingCourse, setCreatingCourse] = useState(false);

  // Edit Course inline state
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [editCode, setEditCode] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editUnits, setEditUnits] = useState('2');
  const [editSemester, setEditSemester] = useState('First Semester');
  const [editLevel, setEditLevel] = useState('100');
  const [editDesc, setEditDesc] = useState('');
  const [savingCourseId, setSavingCourseId] = useState<string | null>(null);
  const [confirmDeleteCourseId, setConfirmDeleteCourseId] = useState<string | null>(null);

  // Upload Material form state
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [materialTitle, setMaterialTitle] = useState('');
  const [materialType, setMaterialType] = useState<CourseMaterialType>('note');
  const [materialDesc, setMaterialDesc] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<UploadedMediaRef | null>(null);
  const [uploadedFileSize, setUploadedFileSize] = useState(0);
  const [submittingMaterial, setSubmittingMaterial] = useState(false);

  // Filter & Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [courseFilterId, setCourseFilterId] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | CourseMaterialType>('ALL');
  const [confirmDeleteMaterialId, setConfirmDeleteMaterialId] = useState<string | null>(null);
  const [busyMaterialId, setBusyMaterialId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authFetch('/api/admin/courses');
      const parsed = await readApiResponse<{
        courses?: CourseRecord[];
        materials?: CourseMaterialRecord[];
      }>(response);

      if (!parsed.ok || !parsed.data) {
        showToast('Could not load courses & materials', 'error', parsed.error || undefined);
        return;
      }

      const loadedCourses = parsed.data.courses || [];
      setCourses(loadedCourses);
      setMaterials(parsed.data.materials || []);
      setSelectedCourseId((prev) =>
        prev && loadedCourses.some((c) => c.id === prev) ? prev : loadedCourses[0]?.id || '',
      );
    } catch (err) {
      logClientError('admin-courses', 'LOAD_FAILED', err);
      showToast('Network error loading courses', 'error');
    } finally {
      setLoading(false);
    }
  }, [authFetch, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateCourse = async (e: FormEvent) => {
    e.preventDefault();
    if (!newCourseCode.trim() || !newCourseTitle.trim()) {
      showToast('Missing course info', 'error', 'Enter both a course code and course title.');
      return;
    }

    setCreatingCourse(true);
    try {
      const response = await authFetch('/api/admin/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseCode: newCourseCode.trim(),
          courseTitle: newCourseTitle.trim(),
          units: Number(newCourseUnits) || 2,
          semester: newCourseSemester.trim() || 'First Semester',
          level: Number(newCourseLevel) || 100,
          description: newCourseDesc.trim() || null,
        }),
      });
      const parsed = await readApiResponse<{ course?: CourseRecord }>(response);
      if (!parsed.ok || !parsed.data?.course) {
        showToast('Could not add course', 'error', parsed.error || undefined);
        return;
      }

      showToast(
        'Course added',
        'success',
        `${parsed.data.course.course_code} — ${parsed.data.course.course_title}`,
      );
      setNewCourseCode('');
      setNewCourseTitle('');
      setNewCourseUnits('2');
      setNewCourseDesc('');
      setShowAddCourse(false);
      setSelectedCourseId(parsed.data.course.id);
      await loadData();
    } catch (err) {
      logClientError('admin-courses', 'CREATE_COURSE_FAILED', err);
      showToast('Network error creating course', 'error');
    } finally {
      setCreatingCourse(false);
    }
  };

  const handleStartEditCourse = (course: CourseRecord) => {
    setEditingCourseId(course.id);
    setEditCode(course.course_code);
    setEditTitle(course.course_title);
    setEditUnits(String(course.units ?? 2));
    setEditSemester(course.semester || 'First Semester');
    setEditLevel(String(course.level || 100));
    setEditDesc(course.description || '');
    setConfirmDeleteCourseId(null);
  };

  const handleSaveCourseEdit = async (courseId: string) => {
    if (!editCode.trim() || !editTitle.trim()) {
      showToast('Missing details', 'error', 'Course code and title cannot be empty.');
      return;
    }

    setSavingCourseId(courseId);
    try {
      const response = await authFetch(`/api/admin/courses/${courseId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseCode: editCode.trim(),
          courseTitle: editTitle.trim(),
          units: Number(editUnits),
          semester: editSemester.trim() || 'First Semester',
          level: Number(editLevel) || 100,
          description: editDesc.trim() || null,
        }),
      });
      const parsed = await readApiResponse<{ course?: CourseRecord }>(response);
      if (!parsed.ok) {
        showToast('Could not update course', 'error', parsed.error || undefined);
        return;
      }
      showToast('Course updated', 'success');
      setEditingCourseId(null);
      await loadData();
    } catch (err) {
      logClientError('admin-courses', 'UPDATE_COURSE_FAILED', err);
      showToast('Network error updating course', 'error');
    } finally {
      setSavingCourseId(null);
    }
  };

  const handleDeleteCourse = async (course: CourseRecord) => {
    setSavingCourseId(course.id);
    try {
      const response = await authFetch(`/api/admin/courses/${course.id}`, {
        method: 'DELETE',
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Delete failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Course removed', 'info', `${course.course_code} and its attachments deleted.`);
      setConfirmDeleteCourseId(null);
      if (editingCourseId === course.id) setEditingCourseId(null);
      await loadData();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-courses', 'DELETE_COURSE_FAILED', err);
      showToast('Network error deleting course', 'error');
    } finally {
      setSavingCourseId(null);
    }
  };

  const handleMaterialFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const targetBucket = materialType === 'past_question' ? 'past-questions' : 'course-materials';
    setUploadingFile(true);
    try {
      const uploaded = await uploadPortalMediaFile(authFetch, file, targetBucket);
      setUploadedFile(uploaded);
      setUploadedFileSize(file.size);
      if (!materialTitle.trim()) {
        const cleanedBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        if (cleanedBase) setMaterialTitle(cleanedBase);
      }
      showToast('Document uploaded', 'success', `${uploaded.fileName} is ready to attach.`);
    } catch (err) {
      logClientError('admin-courses', 'UPLOAD_MATERIAL_FILE_FAILED', err, {
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      });
      showToast(
        'Upload failed',
        'error',
        err instanceof Error ? err.message : 'Unable to upload protected document.',
      );
    } finally {
      setUploadingFile(false);
    }
  };

  const handleSubmitMaterial = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedCourseId) {
      showToast('Select a course', 'error', 'Choose which course this file belongs under.');
      return;
    }
    if (!materialTitle.trim()) {
      showToast('Missing title', 'error', 'Enter a clear title for the material or past question.');
      return;
    }
    if (!uploadedFile) {
      showToast('Upload a file first', 'error', 'Select a PDF, slide deck, Word doc, or image.');
      return;
    }

    setSubmittingMaterial(true);
    try {
      const response = await authFetch(`/api/admin/courses/${selectedCourseId}/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: materialTitle.trim(),
          description: materialDesc.trim() || null,
          materialType,
          storageBucket: uploadedFile.bucket,
          storagePath: uploadedFile.path,
          fileName: uploadedFile.fileName,
          fileSizeBytes: uploadedFileSize,
          mimeType: uploadedFile.mimeType,
        }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not save material', 'error', parsed.error || undefined);
        return;
      }

      const courseObj = courses.find((c) => c.id === selectedCourseId);
      showToast(
        'Material published to private storage',
        'success',
        `Visible to verified paid students under ${courseObj?.course_code || 'selected course'}.`,
      );
      setMaterialTitle('');
      setMaterialDesc('');
      setUploadedFile(null);
      setUploadedFileSize(0);
      await loadData();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-courses', 'SAVE_MATERIAL_FAILED', err);
      showToast('Network error saving material', 'error');
    } finally {
      setSubmittingMaterial(false);
    }
  };

  const handleDeleteMaterial = async (mat: CourseMaterialRecord) => {
    setBusyMaterialId(mat.id);
    try {
      const response = await authFetch(`/api/admin/course-materials/${mat.id}`, {
        method: 'DELETE',
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Delete failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Protected material removed', 'info');
      setConfirmDeleteMaterialId(null);
      await loadData();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-courses', 'DELETE_MATERIAL_FAILED', err);
      showToast('Network error deleting material', 'error');
    } finally {
      setBusyMaterialId(null);
    }
  };

  const handleQuickUploadForCourse = (courseId: string) => {
    setSelectedCourseId(courseId);
    uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const materialCountByCourse = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of materials) {
      map.set(m.course_id, (map.get(m.course_id) || 0) + 1);
    }
    return map;
  }, [materials]);

  const filteredCourses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return courses.filter((course) => {
      if (courseFilterId !== 'ALL' && course.id !== courseFilterId) return false;
      if (!q) return true;
      const matchesCourse =
        course.course_code.toLowerCase().includes(q) ||
        course.course_title.toLowerCase().includes(q) ||
        (course.description || '').toLowerCase().includes(q);
      const courseMats = materials.filter((m) => m.course_id === course.id);
      const matchesMat = courseMats.some(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.file_name.toLowerCase().includes(q) ||
          (m.description || '').toLowerCase().includes(q),
      );
      return matchesCourse || matchesMat;
    });
  }, [courses, materials, courseFilterId, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Top Action & Upload Protected Material Form */}
      <section ref={uploadSectionRef} className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-[#0B1F3A]">
            <BookOpen className="h-5 w-5 text-[#A87E15]" />
            <h2 className="font-display text-base font-semibold">
              Upload Protected Course Material or Past Question
            </h2>
          </div>

          <button
            type="button"
            onClick={() => setShowAddCourse((prev) => !prev)}
            className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg border border-[#0B1F3A] bg-white px-3.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap"
          >
            {showAddCourse ? <X className="h-3.5 w-3.5" /> : <FolderPlus className="h-3.5 w-3.5" />}
            {showAddCourse ? 'Close Add Course' : 'Add New Course'}
          </button>
        </div>

        <p className="mt-1 text-xs text-slate-600">
          All uploaded PDFs, handouts, slide decks, and past questions are stored in private
          buckets. Only verified, dues-paid 100-level students receive temporary signed access
          links inside their Student Dashboard.
        </p>

        {/* Add Course Form Drawer */}
        {showAddCourse && (
          <form
            onSubmit={handleCreateCourse}
            className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#0B1F3A]">
                Add Remaining COET / CCE Course
              </p>
              <span className="text-xs text-slate-500">Shown immediately under courses below</span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div>
                <label htmlFor="new-course-code" className="block text-xs font-semibold text-slate-700">
                  Course Code
                </label>
                <input
                  id="new-course-code"
                  type="text"
                  required
                  value={newCourseCode}
                  onChange={(e) => setNewCourseCode(e.target.value)}
                  placeholder="e.g. CHM 101"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm uppercase focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="new-course-title" className="block text-xs font-semibold text-slate-700">
                  Full Course Title
                </label>
                <input
                  id="new-course-title"
                  type="text"
                  required
                  value={newCourseTitle}
                  onChange={(e) => setNewCourseTitle(e.target.value)}
                  placeholder="e.g. General Chemistry I"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="new-course-units" className="block text-xs font-semibold text-slate-700">
                  Credit Units
                </label>
                <input
                  id="new-course-units"
                  type="number"
                  min={0}
                  max={12}
                  value={newCourseUnits}
                  onChange={(e) => setNewCourseUnits(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="new-course-sem" className="block text-xs font-semibold text-slate-700">
                  Semester
                </label>
                <select
                  id="new-course-sem"
                  value={newCourseSemester}
                  onChange={(e) => setNewCourseSemester(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                >
                  <option value="First Semester">First Semester</option>
                  <option value="Second Semester">Second Semester</option>
                </select>
              </div>

              <div>
                <label htmlFor="new-course-level" className="block text-xs font-semibold text-slate-700">
                  Level
                </label>
                <select
                  id="new-course-level"
                  value={newCourseLevel}
                  onChange={(e) => setNewCourseLevel(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                >
                  <option value="100">100 Level</option>
                  <option value="200">200 Level</option>
                </select>
              </div>

              <div>
                <label htmlFor="new-course-desc" className="block text-xs font-semibold text-slate-700">
                  Short Note / Description (Optional)
                </label>
                <input
                  id="new-course-desc"
                  type="text"
                  value={newCourseDesc}
                  onChange={(e) => setNewCourseDesc(e.target.value)}
                  placeholder="e.g. COET core module"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-4 flex items-center gap-3">
              <button
                type="submit"
                disabled={creatingCourse}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B1F3A] px-4 text-xs font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                {creatingCourse ? 'Adding Course...' : 'Save New Course'}
              </button>
            </div>
          </form>
        )}

        {/* Material Upload Form */}
        <form onSubmit={handleSubmitMaterial} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="mat-course" className="block text-xs font-semibold text-slate-700">
                Course Code &amp; Title
              </label>
              <select
                id="mat-course"
                value={selectedCourseId}
                onChange={(e) => setSelectedCourseId(e.target.value)}
                required
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                {courses.length === 0 ? (
                  <option value="">
                    {loading ? 'Loading courses...' : 'No courses available — add a course first'}
                  </option>
                ) : (
                  courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.course_code} — {c.course_title}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="mat-type" className="block text-xs font-semibold text-slate-700">
                Material Category
              </label>
              <select
                id="mat-type"
                value={materialType}
                onChange={(e) => setMaterialType(e.target.value as CourseMaterialType)}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                <option value="note">Lecture Note / Slides</option>
                <option value="handout">Handout / Practical Manual</option>
                <option value="past_question">Past Question Paper</option>
              </select>
            </div>

            <div>
              <label htmlFor="mat-title" className="block text-xs font-semibold text-slate-700">
                Document Title
              </label>
              <input
                id="mat-title"
                type="text"
                required
                value={materialTitle}
                onChange={(e) => setMaterialTitle(e.target.value)}
                placeholder="e.g. Week 3 Orthographic Projections PDF"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="mat-desc" className="block text-xs font-semibold text-slate-700">
              Study Notes / Description (Optional)
            </label>
            <input
              id="mat-desc"
              type="text"
              value={materialDesc}
              onChange={(e) => setMaterialDesc(e.target.value)}
              placeholder="e.g. Covers engineering scales, dimensioning rules, or 2024/2025 exam questions"
              className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white px-4 py-5 text-center hover:bg-slate-50">
              <div className="flex items-center gap-2 text-sm font-medium text-[#0B1F3A]">
                <Upload className="h-4 w-4 text-[#A87E15]" />
                <span>
                  {uploadingFile
                    ? 'Uploading protected file...'
                    : 'Click to upload PDF, Slide Deck, Word Document, or Clear Scan'}
                </span>
              </div>
              <span className="mt-1 text-xs text-slate-500">
                PDF, PPT/PPTX, DOC/DOCX (up to 25 MB) or JPG/PNG/WebP (up to 15 MB)
              </span>
              <input
                type="file"
                accept=".pdf,.doc,.docx,.ppt,.pptx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/jpeg,image/png,image/webp"
                disabled={uploadingFile}
                onChange={handleMaterialFileChange}
                className="sr-only"
              />
            </label>

            {uploadedFile && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white px-3.5 py-2.5 text-xs">
                <span className="inline-flex items-center gap-2 font-semibold text-emerald-700">
                  <FileText className="h-4 w-4" />
                  Ready: {uploadedFile.fileName} ({formatBytes(uploadedFileSize)})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setUploadedFile(null);
                    setUploadedFileSize(0);
                  }}
                  className="text-red-700 hover:underline"
                >
                  Remove
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submittingMaterial || uploadingFile}
            className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60 whitespace-nowrap"
          >
            {submittingMaterial ? 'Saving Material...' : 'Publish Protected Material'}
          </button>
        </form>
      </section>

      {/* Editable Course Catalog + Grouped Materials */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
              100-Level COET &amp; CCE Courses ({courses.length}) · {materials.length} Protected Files
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Click <strong>Edit Course</strong> on any card to update its course code or full title.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search course or file..."
                className="h-8 w-44 rounded-md border border-slate-300 pl-8 pr-2.5 text-xs focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter by course"
              value={courseFilterId}
              onChange={(e) => setCourseFilterId(e.target.value)}
              className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="ALL">All Courses</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.course_code}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'note', label: 'Notes' },
                  { id: 'handout', label: 'Handouts' },
                  { id: 'past_question', label: 'Past Qs' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTypeFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    typeFilter === tab.id
                      ? 'bg-white text-[#0B1F3A] shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading course catalog and protected files...</div>
        ) : filteredCourses.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No courses match your search or filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filteredCourses.map((course) => {
              const isEditing = editingCourseId === course.id;
              const q = searchQuery.trim().toLowerCase();
              const courseMaterials = materials.filter((m) => {
                if (m.course_id !== course.id) return false;
                if (typeFilter !== 'ALL' && m.material_type !== typeFilter) return false;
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
              const totalCount = materialCountByCourse.get(course.id) || 0;

              return (
                <div key={course.id} className="p-5 sm:p-6">
                  {isEditing ? (
                    <div className="rounded-xl border border-[#0B1F3A]/20 bg-slate-50 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#0B1F3A]">
                          Edit Course Details
                        </p>
                        <button
                          type="button"
                          onClick={() => setEditingCourseId(null)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Course Code
                          </label>
                          <input
                            type="text"
                            value={editCode}
                            onChange={(e) => setEditCode(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs uppercase"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Course Title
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
                            Units
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={12}
                            value={editUnits}
                            onChange={(e) => setEditUnits(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                          />
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Semester
                          </label>
                          <select
                            value={editSemester}
                            onChange={(e) => setEditSemester(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          >
                            <option value="First Semester">First Semester</option>
                            <option value="Second Semester">Second Semester</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Level (100L active)
                          </label>
                          <select
                            value={editLevel}
                            onChange={(e) => setEditLevel(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          >
                            <option value="100">100 Level</option>
                            <option value="200">200 Level</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Description (Optional)
                          </label>
                          <input
                            type="text"
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                            placeholder="Brief syllabus note or lecturer info"
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                          />
                        </div>
                      </div>

                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={savingCourseId === course.id}
                          onClick={() => handleSaveCourseEdit(course.id)}
                          className="inline-flex h-8 items-center rounded-md bg-[#0B1F3A] px-3 text-xs font-semibold text-white hover:bg-[#132E53] disabled:opacity-60"
                        >
                          {savingCourseId === course.id ? 'Saving...' : 'Save Changes'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-mono font-bold text-[#0B1F3A]">
                            {course.course_code}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{course.units} Units</span>
                          <span aria-hidden="true">·</span>
                          <span>{course.semester}</span>
                          <span aria-hidden="true">·</span>
                          <span className={course.level !== 100 ? 'font-semibold text-amber-700' : ''}>
                            {course.level}L{course.level !== 100 ? ' (Hidden from 100L portal)' : ''}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#A87E15] tabular-nums">
                            {totalCount} {totalCount === 1 ? 'File' : 'Files'}
                          </span>
                        </div>
                        <h3 className="mt-1 font-display text-base font-semibold text-[#0B1F3A]">
                          {course.course_title}
                        </h3>
                        {course.description && (
                          <p className="mt-0.5 text-xs text-slate-600">{course.description}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleQuickUploadForCourse(course.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-[#0B1F3A] px-2.5 text-xs font-medium text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          Upload PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartEditCourse(course)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit Course
                        </button>

                        {confirmDeleteCourseId === course.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={savingCourseId === course.id}
                              onClick={() => handleDeleteCourse(course)}
                              className="inline-flex h-8 items-center rounded-md bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-800"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteCourseId(null)}
                              className="inline-flex h-8 items-center rounded-md border border-slate-300 px-2 text-xs text-slate-600 hover:bg-slate-50"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCourseId(course.id)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-red-200 px-2.5 text-xs font-medium text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Course Materials List */}
                  {courseMaterials.length === 0 ? (
                    <p className="mt-3 text-xs text-slate-400">
                      No {typeFilter === 'ALL' ? 'materials' : formatMaterialTypeLabel(typeFilter).toLowerCase()} uploaded under {course.course_code} yet.
                    </p>
                  ) : (
                    <div className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/70">
                      {courseMaterials.map((mat) => (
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

                          <div className="flex shrink-0 items-center gap-2">
                            {isSafeHttpUrl(mat.signed_url) && (
                              <a
                                href={mat.signed_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap"
                              >
                                <ExternalLink className="h-3.5 w-3.5 text-[#A87E15]" />
                                Open File
                              </a>
                            )}

                            {confirmDeleteMaterialId === mat.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={busyMaterialId === mat.id}
                                  onClick={() => handleDeleteMaterial(mat)}
                                  className="inline-flex h-8 items-center rounded-md bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-800"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMaterialId(null)}
                                  className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-600"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={busyMaterialId === mat.id}
                                onClick={() => setConfirmDeleteMaterialId(mat.id)}
                                className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
