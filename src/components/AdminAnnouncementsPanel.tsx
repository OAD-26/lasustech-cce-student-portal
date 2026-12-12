import {
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Link as LinkIcon,
  Megaphone,
  Pencil,
  Pin,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useToast } from '../context/ToastContext.tsx';
import type { AnnouncementCategory, PublicAnnouncement } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import {
  AnnouncementMediaPreview,
  uploadPortalMediaFile,
  type UploadedMediaRef,
} from './MediaPreview.tsx';

interface AdminAnnouncementsPanelProps {
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onStatsChanged?: () => void;
}

const CATEGORY_OPTIONS: { value: AnnouncementCategory; label: string }[] = [
  { value: 'general', label: 'General Notice' },
  { value: 'urgent', label: 'Urgent Alert' },
  { value: 'academic', label: 'Academic Update' },
  { value: 'practical', label: 'Practical / Lab' },
  { value: 'timetable', label: 'Timetable Update' },
  { value: 'administrative', label: 'Administrative' },
];

export function AdminAnnouncementsPanel({
  authFetch,
  onStatsChanged,
}: AdminAnnouncementsPanelProps) {
  const { showToast } = useToast();

  const [announcements, setAnnouncements] = useState<PublicAnnouncement[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'ALL' | 'PUBLIC' | 'STUDENTS' | 'PINNED'>('ALL');
  const [schemaUpgraded, setSchemaUpgraded] = useState(true);

  // Composer / Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<AnnouncementCategory>('general');
  const [isPublic, setIsPublic] = useState(true);
  const [isPinned, setIsPinned] = useState(false);

  // Media attachment state
  const [mediaMode, setMediaMode] = useState<'none' | 'upload' | 'url'>('upload');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadedMedia, setUploadedMedia] = useState<UploadedMediaRef | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [externalMediaUrl, setExternalMediaUrl] = useState('');
  const [externalMediaType, setExternalMediaType] = useState<'image' | 'video'>('image');
  const [clearExistingMedia, setClearExistingMedia] = useState(false);
  const [existingEditPreview, setExistingEditPreview] = useState<{
    mediaType: 'none' | 'image' | 'video';
    mediaUrl: string | null;
    fileName: string | null;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAnnouncements = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authFetch('/api/admin/announcements');
      const parsed = await readApiResponse<{
        announcements?: PublicAnnouncement[];
        schemaUpgraded?: boolean;
      }>(response);

      if (!parsed.ok || !parsed.data) {
        showToast('Could not load announcements', 'error', parsed.error || undefined);
        return;
      }

      setAnnouncements(parsed.data.announcements || []);
      setSchemaUpgraded(parsed.data.schemaUpgraded !== false);
    } catch (err) {
      logClientError('admin-announcements', 'LOAD_FAILED', err);
      showToast('Network error loading announcements', 'error');
    } finally {
      setLoading(false);
    }
  }, [authFetch, showToast]);

  useEffect(() => {
    loadAnnouncements();
  }, [loadAnnouncements]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const resetComposer = () => {
    setEditingId(null);
    setTitle('');
    setBody('');
    setCategory('general');
    setIsPublic(true);
    setIsPinned(false);
    setMediaMode('upload');
    setUploadedMedia(null);
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setExternalMediaUrl('');
    setExternalMediaType('image');
    setClearExistingMedia(false);
    setExistingEditPreview(null);
  };

  const handleMediaFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const isVideo = file.type.startsWith('video/');
    const isImage = file.type.startsWith('image/');
    if (!isVideo && !isImage) {
      showToast(
        'Unsupported file type',
        'error',
        'Select a JPG, PNG, WebP, GIF image or MP4, WebM, MOV video.',
      );
      return;
    }

    setUploadingMedia(true);
    setClearExistingMedia(false);
    try {
      const uploaded = await uploadPortalMediaFile(authFetch, file, 'announcement-attachments');
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
      setLocalPreviewUrl(URL.createObjectURL(file));
      setUploadedMedia(uploaded);
      showToast(
        isVideo ? 'Video attached' : 'Image attached',
        'success',
        `${uploaded.fileName} uploaded and ready to publish.`,
      );
    } catch (err) {
      logClientError('admin-announcements', 'MEDIA_UPLOAD_FAILED', err, {
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      });
      showToast(
        'Media upload failed',
        'error',
        err instanceof Error ? err.message : 'Unable to upload file.',
      );
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleStartEdit = (item: PublicAnnouncement) => {
    setEditingId(item.id);
    setTitle(item.title);
    setBody(item.body);
    setCategory(item.category);
    setIsPublic(item.is_public);
    setIsPinned(item.is_pinned);
    setUploadedMedia(null);
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setClearExistingMedia(false);
    if (item.external_media_url) {
      setMediaMode('url');
      setExternalMediaUrl(item.external_media_url);
      setExternalMediaType(item.media_type === 'video' ? 'video' : 'image');
      setExistingEditPreview(null);
    } else {
      setMediaMode('upload');
      setExternalMediaUrl('');
      setExistingEditPreview(
        item.media_type && item.media_type !== 'none'
          ? {
              mediaType: item.media_type,
              mediaUrl: item.media_signed_url || null,
              fileName: item.media_file_name || null,
            }
          : null,
      );
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      showToast('Missing details', 'error', 'Enter both a title and announcement message.');
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        body: body.trim(),
        category,
        isPublic,
        isPinned,
      };

      if (mediaMode === 'upload' && uploadedMedia) {
        payload.mediaType = uploadedMedia.mediaKind === 'video' ? 'video' : 'image';
        payload.mediaBucket = uploadedMedia.bucket;
        payload.mediaPath = uploadedMedia.path;
        payload.mediaMimeType = uploadedMedia.mimeType;
        payload.mediaFileName = uploadedMedia.fileName;
      } else if (mediaMode === 'url' && externalMediaUrl.trim()) {
        payload.mediaType = externalMediaType;
        payload.externalMediaUrl = externalMediaUrl.trim();
      } else if (editingId && (clearExistingMedia || mediaMode === 'none' || (mediaMode === 'url' && !externalMediaUrl.trim()))) {
        payload.clearMedia = true;
      }

      const endpoint = editingId
        ? `/api/admin/announcements/${editingId}`
        : '/api/admin/announcements';
      const method = editingId ? 'PATCH' : 'POST';

      const response = await authFetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not save announcement', 'error', parsed.error || undefined);
        return;
      }

      showToast(
        editingId ? 'Announcement updated' : 'Announcement published',
        'success',
        isPublic
          ? 'Visible on the public homepage and Student Dashboard.'
          : 'Visible inside signed-in Student Dashboards only.',
      );
      resetComposer();
      await loadAnnouncements();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-announcements', 'SAVE_FAILED', err);
      showToast('Network error saving announcement', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickToggle = async (
    item: PublicAnnouncement,
    patch: { isPublic?: boolean; isPinned?: boolean },
  ) => {
    setBusyId(item.id);
    try {
      const response = await authFetch(`/api/admin/announcements/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Update failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Announcement updated', 'success');
      await loadAnnouncements();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-announcements', 'QUICK_TOGGLE_FAILED', err);
      showToast('Network error updating announcement', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: PublicAnnouncement) => {
    setBusyId(item.id);
    try {
      const response = await authFetch(`/api/admin/announcements/${item.id}`, {
        method: 'DELETE',
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Delete failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Announcement deleted', 'info');
      if (editingId === item.id) resetComposer();
      await loadAnnouncements();
      onStatsChanged?.();
    } catch (err) {
      logClientError('admin-announcements', 'DELETE_FAILED', err);
      showToast('Network error deleting announcement', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const filtered = announcements.filter((a) => {
    if (filter === 'PUBLIC') return a.is_public;
    if (filter === 'STUDENTS') return !a.is_public;
    if (filter === 'PINNED') return a.is_pinned;
    return true;
  });

  return (
    <div className="space-y-6">
      {!schemaUpgraded && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
          <p className="font-semibold">
            Optional SQL Upgrade Available (004_announcements_media_and_timetables.sql)
          </p>
          <p className="mt-1">
            Your announcements and image/video attachments already work via compatibility storage.
            When convenient, run Upgrade SQL (004) under <strong>Environment &amp; Setup</strong>{' '}
            to add native media columns directly on the announcements table.
          </p>
        </div>
      )}

      {/* Publish / Edit Announcement Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[#0B1F3A]">
            <Megaphone className="h-5 w-5 text-[#A87E15]" />
            <h2 className="font-display text-base font-semibold">
              {editingId ? 'Edit Announcement' : 'Publish Public or Student Announcement'}
            </h2>
          </div>
          {editingId && (
            <button
              type="button"
              onClick={resetComposer}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <X className="h-3.5 w-3.5" />
              Cancel Edit
            </button>
          )}
        </div>

        <p className="mt-1 text-xs text-slate-600">
          Announcements marked <strong>Public (Homepage + Students)</strong> appear immediately on
          the main portal landing page with any attached image or video.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="ann-title" className="block text-xs font-semibold text-slate-700">
                Announcement Title
              </label>
              <input
                id="ann-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. 100L Engineering Drawing Studio Orientation"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="ann-cat" className="block text-xs font-semibold text-slate-700">
                Category
              </label>
              <select
                id="ann-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as AnnouncementCategory)}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="ann-body" className="block text-xs font-semibold text-slate-700">
              Announcement Message
            </label>
            <textarea
              id="ann-body"
              rows={4}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write the full announcement details, dates, venues, or instructions for students..."
              className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          {/* Media Attachment Area */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#0B1F3A]">
                Announcement Image or Video (Optional)
              </p>
              <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
                {[
                  { id: 'upload' as const, label: 'Upload File', icon: Upload },
                  { id: 'url' as const, label: 'Paste Media Link', icon: LinkIcon },
                  { id: 'none' as const, label: 'Text Only', icon: X },
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setMediaMode(tab.id);
                        if (tab.id === 'none' && editingId) {
                          setClearExistingMedia(true);
                          setUploadedMedia(null);
                          setExternalMediaUrl('');
                        }
                      }}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        mediaMode === tab.id
                          ? 'bg-white text-[#0B1F3A] shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {mediaMode === 'upload' && (
              <div className="mt-3 space-y-3">
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white px-4 py-5 text-center hover:bg-slate-50">
                  <div className="flex items-center gap-2 text-sm font-medium text-[#0B1F3A]">
                    <ImageIcon className="h-4 w-4 text-[#A87E15]" />
                    <Film className="h-4 w-4 text-[#A87E15]" />
                    <span>
                      {uploadingMedia
                        ? 'Uploading media...'
                        : 'Click to upload an Image (up to 15 MB) or Video (MP4/WebM/MOV up to 50 MB)'}
                    </span>
                  </div>
                  <span className="mt-1 text-xs text-slate-500">
                    JPG, PNG, WebP, GIF, MP4, WebM, MOV supported
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                    disabled={uploadingMedia}
                    onChange={handleMediaFileChange}
                    className="sr-only"
                  />
                </label>

                {uploadedMedia && (
                  <div className="rounded-lg border border-emerald-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-emerald-700">
                        Attached ({uploadedMedia.mediaKind}): {uploadedMedia.fileName}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setUploadedMedia(null);
                          if (localPreviewUrl) {
                            URL.revokeObjectURL(localPreviewUrl);
                            setLocalPreviewUrl(null);
                          }
                        }}
                        className="text-red-700 hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                    {localPreviewUrl && (
                      <AnnouncementMediaPreview
                        mediaType={uploadedMedia.mediaKind === 'video' ? 'video' : 'image'}
                        mediaUrl={localPreviewUrl}
                        title={uploadedMedia.fileName}
                        fileName={uploadedMedia.fileName}
                        compact
                      />
                    )}
                  </div>
                )}

                {!uploadedMedia && !clearExistingMedia && existingEditPreview && (
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-700">
                        Current attachment: {existingEditPreview.fileName || existingEditPreview.mediaType}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setClearExistingMedia(true);
                          setExistingEditPreview(null);
                        }}
                        className="text-red-700 hover:underline"
                      >
                        Remove current attachment
                      </button>
                    </div>
                    <AnnouncementMediaPreview
                      mediaType={existingEditPreview.mediaType}
                      mediaUrl={existingEditPreview.mediaUrl}
                      title={title || 'Current media'}
                      fileName={existingEditPreview.fileName}
                      compact
                    />
                  </div>
                )}
              </div>
            )}

            {mediaMode === 'url' && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="ann-ext-url" className="block text-xs font-semibold text-slate-700">
                    Image or Video URL (https://...)
                  </label>
                  <input
                    id="ann-ext-url"
                    type="url"
                    value={externalMediaUrl}
                    onChange={(e) => setExternalMediaUrl(e.target.value)}
                    placeholder="https://youtube.com/watch?v=... or https://.../poster.jpg"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="ann-ext-type" className="block text-xs font-semibold text-slate-700">
                    Media Type
                  </label>
                  <select
                    id="ann-ext-type"
                    value={externalMediaType}
                    onChange={(e) => setExternalMediaType(e.target.value as 'image' | 'video')}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  >
                    <option value="image">Image</option>
                    <option value="video">Video</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Visibility & Pin Checkboxes */}
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Publish to Public Homepage (visible to everyone + students)</span>
            </label>

            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Pin to top of Notice Board</span>
            </label>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={submitting || uploadingMedia}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60 whitespace-nowrap"
            >
              {submitting
                ? 'Saving...'
                : editingId
                  ? 'Save Announcement Changes'
                  : 'Publish Announcement'}
            </button>
          </div>
        </form>
      </section>

      {/* Published Announcements List */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
              Published Announcements ({announcements.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Manage public homepage announcements and student-only notices.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'PUBLIC', label: 'Public' },
                  { id: 'STUDENTS', label: 'Students Only' },
                  { id: 'PINNED', label: 'Pinned' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    filter === tab.id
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
              onClick={loadAnnouncements}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading announcements...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No announcements match this filter yet. Publish your first public announcement above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filtered.map((item) => (
              <article key={item.id} className="p-5 sm:p-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="capitalize font-semibold text-[#A87E15]">
                        {item.category}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-semibold ${
                          item.is_public ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {item.is_public ? 'Public Homepage + Students' : 'Students Only'}
                      </span>
                      {item.is_pinned && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#0B1F3A]">Pinned</span>
                        </>
                      )}
                      {item.media_type && item.media_type !== 'none' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize text-slate-700">
                            Includes {item.media_type}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <time dateTime={item.published_at} className="tabular-nums">
                        {new Date(item.published_at).toLocaleDateString('en-NG', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })}
                      </time>
                    </div>

                    <h3 className="mt-2 font-display text-lg font-semibold text-[#0B1F3A]">
                      {item.title}
                    </h3>
                    <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                      {item.body}
                    </p>

                    <AnnouncementMediaPreview
                      mediaType={item.media_type}
                      mediaUrl={item.media_signed_url || item.external_media_url}
                      title={item.title}
                      fileName={item.media_file_name}
                      compact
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
                      onClick={() => handleQuickToggle(item, { isPublic: !item.is_public })}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {item.is_public ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          Hide Public
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          Make Public
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleQuickToggle(item, { isPinned: !item.is_pinned })}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Pin className="h-3.5 w-3.5" />
                      {item.is_pinned ? 'Unpin' : 'Pin'}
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
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
