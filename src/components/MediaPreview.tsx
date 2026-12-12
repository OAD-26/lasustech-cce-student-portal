import { ExternalLink, FileText, Film, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readApiResponse } from '../utils/api.ts';

export interface UploadedMediaRef {
  bucket: string;
  path: string;
  mimeType: string;
  fileName: string;
  mediaKind: 'image' | 'video' | 'document';
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function extractYouTubeEmbedUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
    } else if (host.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/shorts/')) {
        videoId = parsed.pathname.split('/')[2] || '';
      } else if (parsed.pathname.startsWith('/embed/')) {
        videoId = parsed.pathname.split('/')[2] || '';
      } else {
        videoId = parsed.searchParams.get('v') || '';
      }
    }
    if (/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return `https://www.youtube-nocookie.com/embed/${videoId}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Uploads an image, video, or PDF directly to Supabase Storage via a server-signed
 * upload URL (bypasses Vercel's 4.5 MB serverless limit for videos), with an
 * automatic multipart fallback for <= 4 MB files if needed.
 */
export async function uploadPortalMediaFile(
  authFetch: (input: string, init?: RequestInit) => Promise<Response>,
  file: File,
  bucket:
    | 'announcement-attachments'
    | 'student-media'
    | 'payment-receipts'
    | 'course-materials'
    | 'past-questions',
  purpose?: 'media-center',
): Promise<UploadedMediaRef> {
  const mimeType = file.type || 'application/octet-stream';

  const prepRes = await authFetch('/api/admin/media/upload-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bucket,
      fileName: file.name,
      mimeType,
      fileSizeBytes: file.size,
      purpose,
    }),
  });

  const parsedPrep = await readApiResponse<{
    signedUrl: string;
    token: string;
    path: string;
    bucket: string;
    mimeType: string;
    fileName: string;
    mediaKind: 'image' | 'video' | 'document';
  }>(prepRes);

  if (!parsedPrep.ok || !parsedPrep.data?.signedUrl) {
    throw new Error(parsedPrep.error || 'Could not prepare media upload.');
  }

  const { signedUrl, path, mimeType: cleanMime, fileName, mediaKind } = parsedPrep.data;

  try {
    const formData = new FormData();
    formData.append('cacheControl', '3600');
    formData.append('', file);

    const putRes = await fetch(signedUrl, {
      method: 'PUT',
      body: formData,
    });

    if (putRes.ok) {
      return {
        bucket,
        path,
        mimeType: cleanMime,
        fileName,
        mediaKind,
      };
    }
    throw new Error(`Direct storage upload failed (HTTP ${putRes.status}).`);
  } catch (directErr) {
    if (file.size > 4 * 1024 * 1024 && directErr instanceof Error && directErr.message.startsWith('Direct storage upload')) {
      throw directErr;
    }
    // Fall back to direct server multipart upload below for <= 4 MB files
  }

  if (file.size <= 4 * 1024 * 1024) {
    const fallbackForm = new FormData();
    fallbackForm.append('bucket', bucket);
    if (purpose) {
      fallbackForm.append('purpose', purpose);
    }
    fallbackForm.append('file', file);

    const fbRes = await authFetch('/api/admin/media/upload', {
      method: 'POST',
      body: fallbackForm,
    });

    const parsedFb = await readApiResponse<UploadedMediaRef>(fbRes);
    if (parsedFb.ok && parsedFb.data?.path) {
      return parsedFb.data;
    }
    throw new Error(parsedFb.error || 'Media upload failed.');
  }

  throw new Error(
    'Direct storage upload was blocked for this file (> 4 MB). Check Supabase Storage CORS settings or paste an https:// video link instead.',
  );
}

interface AnnouncementMediaPreviewProps {
  mediaType?: 'none' | 'image' | 'video';
  mediaUrl?: string | null;
  title: string;
  fileName?: string | null;
  compact?: boolean;
}

export function AnnouncementMediaPreview({
  mediaType = 'none',
  mediaUrl,
  title,
  fileName,
  compact = false,
}: AnnouncementMediaPreviewProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [mediaUrl]);

  if (mediaType === 'none' || !isSafeHttpUrl(mediaUrl)) {
    return null;
  }

  const heightClass = compact ? 'max-h-52' : 'max-h-80';

  if (mediaType === 'video') {
    const ytEmbed = extractYouTubeEmbedUrl(mediaUrl);
    if (ytEmbed) {
      return (
        <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-950">
          <iframe
            src={ytEmbed}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="aspect-video w-full"
          />
        </div>
      );
    }

    if (failed) {
      return (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-2">
            <Film className="h-4 w-4 text-[#A87E15]" />
            {fileName || 'Announcement video'}
          </span>
          <a
            href={mediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-[#0B1F3A] hover:underline"
          >
            Open video <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      );
    }

    return (
      <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-950">
        <video
          src={mediaUrl}
          controls
          playsInline
          preload="metadata"
          onError={() => setFailed(true)}
          className={`w-full object-contain ${heightClass}`}
        >
          Your browser does not support video playback.
        </video>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
        <span className="inline-flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-[#A87E15]" />
          {fileName || 'Announcement image'}
        </span>
        <a
          href={mediaUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-semibold text-[#0B1F3A] hover:underline"
        >
          View image <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    );
  }

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
      <img
        src={mediaUrl}
        alt={title}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`w-full object-cover ${heightClass}`}
      />
    </div>
  );
}

interface AttachmentLinkProps {
  url?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  title: string;
}

export function TimetableAttachmentPreview({
  url,
  mimeType,
  fileName,
  title,
}: AttachmentLinkProps) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [url]);

  if (!isSafeHttpUrl(url)) return null;

  const isImage = Boolean(mimeType?.startsWith('image/'));

  return (
    <div className="mt-3 space-y-2">
      {isImage && !imgFailed && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          <img
            src={url}
            alt={title}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="max-h-64 w-full object-contain"
          />
        </div>
      )}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap"
      >
        <FileText className="h-3.5 w-3.5 text-[#A87E15]" />
        <span>{fileName || 'Open Attached Timetable / Notice'}</span>
        <ExternalLink className="h-3 w-3 text-slate-400" />
      </a>
    </div>
  );
}
