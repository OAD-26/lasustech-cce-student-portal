import {
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Link as LinkIcon,
  Lock,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useToast } from '../context/ToastContext.tsx';
import type { MediaCenterCategory, MediaCenterItem } from '../types/portal.ts';
import { logClientError, readApiResponse } from '../utils/api.ts';
import {
  AnnouncementMediaPreview,
  TimetableAttachmentPreview,
  uploadPortalMediaFile,
  type UploadedMediaRef,
} from './MediaPreview.tsx';

interface AdminMediaCenterPanelProps {
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

const CATEGORY_OPTIONS: { value: MediaCenterCategory; label: string }[] = [
  { value: 'events', label: 'Departmental Event' },
  { value: 'orientation', label: 'Orientation & Welcome' },
  { value: 'posters', label: 'Official Poster / Flyer' },
  { value: 'laboratory', label: 'Lab & Workshop Session' },
  { value: 'departmental', label: 'Departmental Highlight' },
];

export function formatMediaCategoryLabel(cat: string): string {
  return CATEGORY_OPTIONS.find((c) => c.value === cat)?.label || 'Departmental Media';
}

export function AdminMediaCenterPanel({ authFetch }: AdminMediaCenterPanelProps) {
  const { showToast } = useToast();

  const [items, setItems] = useState<MediaCenterItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [visibilityFilter, setVisibilityFilter] = useState<'ALL' | 'STUDENTS' | 'PUBLIC'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | MediaCenterCategory>('ALL');

  // Create / Edit state
  const [editingItem, setEditingItem] = useState<MediaCenterItem | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<MediaCenterCategory>('events');
  const [mediaType, setMediaType] = useState<'image' | 'poster' | 'video'>('image');
  // Defaults to Students Only (Private Storage) as requested
  const [isPublic, setIsPublic] = useState(false);

  // Source mode (when creating)
  const [sourceMode, setSourceMode] = useState<'upload' | 'url'>('upload');
  const [uploading, setUploading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<UploadedMediaRef | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [externalMediaUrl, setExternalMediaUrl] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authFetch('/api/admin/media-center');
      const parsed = await readApiResponse<{ items?: MediaCenterItem[] }>(response);
      if (!parsed.ok || !parsed.data) {
        showToast('Could not load Departmental Media Centre', 'error', parsed.error || undefined);
        return;
      }
      setItems(parsed.data.items || []);
    } catch (err) {
      logClientError('admin-media-center', 'LOAD_FAILED', err);
      showToast('Network error loading Media Centre', 'error');
    } finally {
      setLoading(false);
    }
  }, [authFetch, showToast]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  const resetForm = () => {
    setEditingItem(null);
    setTitle('');
    setDescription('');
    setCategory('events');
    setMediaType('image');
    setIsPublic(false);
    setSourceMode('upload');
    setUploadedFile(null);
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setExternalMediaUrl('');
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    try {
      const uploaded = await uploadPortalMediaFile(authFetch, file, 'student-media', 'media-center');
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(
        uploaded.mediaKind === 'image' || uploaded.mediaKind === 'video'
          ? URL.createObjectURL(file)
          : null,
      );
      setUploadedFile(uploaded);
      if (uploaded.mediaKind === 'video') {
        setMediaType('video');
      } else if (uploaded.mediaKind === 'document') {
        setMediaType('poster');
      }
      if (!title.trim()) {
        const cleaned = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        if (cleaned) setTitle(cleaned);
      }
      showToast('Media uploaded to private storage', 'success', uploaded.fileName);
    } catch (err) {
      logClientError('admin-media-center', 'UPLOAD_FAILED', err, {
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      });
      showToast(
        'Upload failed',
        'error',
        err instanceof Error ? err.message : 'Could not upload media file.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleStartEdit = (item: MediaCenterItem) => {
    setEditingItem(item);
    setTitle(item.title);
    setDescription(item.description || '');
    setCategory(
      CATEGORY_OPTIONS.some((c) => c.value === item.category)
        ? (item.category as MediaCenterCategory)
        : 'departmental',
    );
    setMediaType(item.media_type);
    setIsPublic(item.is_public);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      showToast('Missing title', 'error', 'Enter a title for this photo, poster, or video.');
      return;
    }

    if (editingItem) {
      setSubmitting(true);
      try {
        const response = await authFetch(`/api/admin/media-center/${editingItem.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim(),
            description: description.trim() || null,
            category,
            mediaType,
            isPublic,
          }),
        });
        const parsed = await readApiResponse(response);
        if (!parsed.ok) {
          showToast('Update failed', 'error', parsed.error || undefined);
          return;
        }
        showToast(
          'Media item updated',
          'success',
          isPublic ? 'Now visible publicly and to verified students.' : 'Restricted to verified students only.',
        );
        resetForm();
        await loadItems();
      } catch (err) {
        logClientError('admin-media-center', 'UPDATE_FAILED', err);
        showToast('Network error updating media item', 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (sourceMode === 'upload' && !uploadedFile) {
      showToast('Select a file first', 'error', 'Upload a photo, poster, PDF, or video.');
      return;
    }
    if (sourceMode === 'url' && !externalMediaUrl.trim()) {
      showToast('Enter a media URL', 'error', 'Provide an https:// link to the orientation video or image.');
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        description: description.trim() || null,
        category,
        mediaType,
        isPublic,
      };

      if (sourceMode === 'upload' && uploadedFile) {
        payload.storageBucket = uploadedFile.bucket;
        payload.storagePath = uploadedFile.path;
        payload.mimeType = uploadedFile.mimeType;
        payload.fileName = uploadedFile.fileName;
      } else {
        payload.externalMediaUrl = externalMediaUrl.trim();
      }

      const response = await authFetch('/api/admin/media-center', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not save media item', 'error', parsed.error || undefined);
        return;
      }

      showToast(
        'Published to Departmental Media Centre',
        'success',
        isPublic
          ? 'Visible on the public homepage gallery and inside Student Dashboards.'
          : 'Stored privately — visible to verified paid students only.',
      );
      resetForm();
      await loadItems();
    } catch (err) {
      logClientError('admin-media-center', 'CREATE_FAILED', err);
      showToast('Network error publishing media', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleVisibility = async (item: MediaCenterItem) => {
    setBusyId(item.id);
    try {
      const nextPublic = !item.is_public;
      const response = await authFetch(`/api/admin/media-center/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublic: nextPublic }),
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Could not change visibility', 'error', parsed.error || undefined);
        return;
      }
      showToast(
        nextPublic ? 'Now visible publicly & to students' : 'Restricted to Students Only',
        'success',
      );
      await loadItems();
    } catch (err) {
      logClientError('admin-media-center', 'TOGGLE_VISIBILITY_FAILED', err);
      showToast('Network error updating visibility', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: MediaCenterItem) => {
    setBusyId(item.id);
    try {
      const response = await authFetch(`/api/admin/media-center/${item.id}`, {
        method: 'DELETE',
      });
      const parsed = await readApiResponse(response);
      if (!parsed.ok) {
        showToast('Delete failed', 'error', parsed.error || undefined);
        return;
      }
      showToast('Media item deleted', 'info');
      setConfirmDeleteId(null);
      if (editingItem?.id === item.id) resetForm();
      await loadItems();
    } catch (err) {
      logClientError('admin-media-center', 'DELETE_FAILED', err);
      showToast('Network error deleting media item', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const filtered = items.filter((item) => {
    if (visibilityFilter === 'STUDENTS' && item.is_public) return false;
    if (visibilityFilter === 'PUBLIC' && !item.is_public) return false;
    if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Publish / Edit Media Item Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[#0B1F3A]">
            <ImageIcon className="h-5 w-5 text-[#A87E15]" />
            <h2 className="font-display text-base font-semibold">
              {editingItem
                ? 'Edit Departmental Media Item'
                : 'Add Photo, Event Poster, or Orientation Video'}
            </h2>
          </div>

          {editingItem && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <X className="h-3.5 w-3.5" />
              Cancel Edit
            </button>
          )}
        </div>

        <p className="mt-1 text-xs text-slate-600">
          Files uploaded here are saved in private storage and default to{' '}
          <strong>Students Only</strong>. You can switch any item between{' '}
          <strong>Students Only</strong> and <strong>Public &amp; Students</strong> anytime.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="md:col-span-2">
              <label htmlFor="mc-title" className="block text-xs font-semibold text-slate-700">
                Media Title
              </label>
              <input
                id="mc-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. 100L Civil Engineering Matriculation & Orientation Highlights"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mc-cat" className="block text-xs font-semibold text-slate-700">
                Category
              </label>
              <select
                id="mc-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as MediaCenterCategory)}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mc-type" className="block text-xs font-semibold text-slate-700">
                Media Format
              </label>
              <select
                id="mc-type"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as 'image' | 'poster' | 'video')}
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
              >
                <option value="image">Event Photo</option>
                <option value="poster">Poster / Flyer (Image or PDF)</option>
                <option value="video">Orientation / Departmental Video</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="mc-desc" className="block text-xs font-semibold text-slate-700">
              Caption or Event Notes (Optional)
            </label>
            <textarea
              id="mc-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add event date, venue, or context for 100-level students..."
              className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm focus:border-[#0B1F3A] focus:outline-none"
            />
          </div>

          {!editingItem && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#0B1F3A]">
                  Media Source (Private Storage Upload or Video Link)
                </p>
                <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
                  <button
                    type="button"
                    onClick={() => setSourceMode('upload')}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap ${
                      sourceMode === 'upload'
                        ? 'bg-white text-[#0B1F3A] shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload File
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceMode('url')}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap ${
                      sourceMode === 'url'
                        ? 'bg-white text-[#0B1F3A] shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <LinkIcon className="h-3.5 w-3.5" />
                    Paste Video / Image Link
                  </button>
                </div>
              </div>

              {sourceMode === 'upload' ? (
                <div className="mt-3 space-y-3">
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white px-4 py-5 text-center hover:bg-slate-50">
                    <div className="flex items-center gap-2 text-sm font-medium text-[#0B1F3A]">
                      <ImageIcon className="h-4 w-4 text-[#A87E15]" />
                      <Film className="h-4 w-4 text-[#A87E15]" />
                      <span>
                        {uploading
                          ? 'Uploading to private storage...'
                          : 'Click to upload Photo (15 MB), PDF Poster (15 MB), or Video (50 MB)'}
                      </span>
                    </div>
                    <span className="mt-1 text-xs text-slate-500">
                      JPG, PNG, WebP, GIF, PDF, MP4, WebM, MOV supported
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,video/mp4,video/webm,video/quicktime"
                      disabled={uploading}
                      onChange={handleFileChange}
                      className="sr-only"
                    />
                  </label>

                  {uploadedFile && (
                    <div className="rounded-lg border border-emerald-200 bg-white p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-emerald-700">
                          Ready ({uploadedFile.mediaKind}): {uploadedFile.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setUploadedFile(null);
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
                          mediaType={uploadedFile.mediaKind === 'video' ? 'video' : 'image'}
                          mediaUrl={localPreviewUrl}
                          title={uploadedFile.fileName}
                          fileName={uploadedFile.fileName}
                          compact
                        />
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-3">
                  <label htmlFor="mc-url" className="block text-xs font-semibold text-slate-700">
                    External Video or Image URL (https://...)
                  </label>
                  <input
                    id="mc-url"
                    type="url"
                    value={externalMediaUrl}
                    onChange={(e) => setExternalMediaUrl(e.target.value)}
                    placeholder="https://youtube.com/watch?v=... or https://..."
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  />
                </div>
              )}
            </div>
          )}

          {/* Visibility Switch */}
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="radio"
                name="mc-visibility"
                checked={!isPublic}
                onChange={() => setIsPublic(false)}
              />
              <Lock className="h-3.5 w-3.5 text-[#A87E15]" />
              <span>Verified Students Only (Private — Default)</span>
            </label>

            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="radio"
                name="mc-visibility"
                checked={isPublic}
                onChange={() => setIsPublic(true)}
              />
              <Eye className="h-3.5 w-3.5 text-emerald-700" />
              <span>Public &amp; Students (Show on Public Homepage Gallery too)</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting || uploading}
            className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0B1F3A] px-5 text-sm font-semibold text-white hover:bg-[#132E53] disabled:opacity-60 whitespace-nowrap"
          >
            {submitting
              ? 'Saving...'
              : editingItem
                ? 'Save Changes'
                : 'Save to Departmental Media Centre'}
          </button>
        </form>
      </section>

      {/* Media Gallery List */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0B1F3A]">
              Departmental Media Centre ({items.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Switch visibility anytime between private student-only viewing and the public
              homepage gallery.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter media category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | MediaCenterCategory)}
              className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="ALL">All Categories</option>
              {CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'STUDENTS', label: 'Students Only' },
                  { id: 'PUBLIC', label: 'Public' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setVisibilityFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    visibilityFilter === tab.id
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
          <div className="p-6 text-sm text-slate-500">Loading Departmental Media Centre...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No media items match this filter yet. Upload an event photo, poster, or orientation
            video above.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 p-5 md:grid-cols-2">
            {filtered.map((item) => {
              const previewUrl = item.media_signed_url || item.external_media_url;
              const isPdfPoster = item.mime_type === 'application/pdf';

              return (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/60 p-5"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-[#A87E15]">
                        {formatMediaCategoryLabel(item.category)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{item.media_type}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-semibold ${
                          item.is_public ? 'text-emerald-700' : 'text-[#0B1F3A]'
                        }`}
                      >
                        {item.is_public ? 'Public & Students' : 'Students Only (Private)'}
                      </span>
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
                      <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-600">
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
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleStartEdit(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </button>

                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleToggleVisibility(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#0B1F3A] hover:bg-slate-50"
                    >
                      {item.is_public ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          Restrict to Students
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          Make Public
                        </>
                      )}
                    </button>

                    {confirmDeleteId === item.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleDelete(item)}
                          className="inline-flex h-8 items-center rounded-md bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-800"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => setConfirmDeleteId(item.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
