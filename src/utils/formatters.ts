import { DeviceCategory, FileCategory, LocalDeviceProfile } from '../types/transfer';

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  const value = bytes / Math.pow(k, i);
  const decimals = i === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${sizes[i]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

export function detectFileCategory(mimeType: string, fileName: string): FileCategory {
  const lowerMime = mimeType.toLowerCase();
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';

  if (lowerMime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'].includes(ext)) {
    return 'image';
  }
  if (lowerMime.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(ext)) {
    return 'video';
  }
  if (
    lowerMime.includes('zip') ||
    lowerMime.includes('compressed') ||
    lowerMime.includes('tar') ||
    lowerMime.includes('x-rar') ||
    ['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)
  ) {
    return 'archive';
  }
  if (
    lowerMime.includes('pdf') ||
    lowerMime.includes('document') ||
    lowerMime.includes('text/') ||
    lowerMime.includes('spreadsheet') ||
    lowerMime.includes('presentation') ||
    ['pdf', 'doc', 'docx', 'txt', 'md', 'csv', 'xlsx', 'pptx', 'json'].includes(ext)
  ) {
    return 'document';
  }
  return 'other';
}

export function formatFileTypeLabel(mimeType: string, fileName: string): string {
  const ext = fileName.split('.').pop()?.toUpperCase();
  if (mimeType) {
    const shortMime = mimeType.split('/').pop()?.toUpperCase();
    if (shortMime && shortMime.length <= 10) return shortMime;
  }
  return ext && ext.length <= 8 ? ext : 'FILE';
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const block = (len: number) =>
    Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `BF-${block(4)}-${block(4)}`;
}

export function generateSecurityCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function detectLocalDevice(): LocalDeviceProfile {
  if (typeof navigator === 'undefined') {
    return {
      name: 'Workstation Browser',
      type: 'desktop',
      osLabel: 'Desktop OS',
      browserLabel: 'Web Browser',
    };
  }

  const ua = navigator.userAgent;
  let osLabel = 'Desktop';
  if (/Windows/i.test(ua)) osLabel = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) osLabel = /iPhone|iPad/i.test(ua) ? 'iOS' : 'macOS';
  else if (/Android/i.test(ua)) osLabel = 'Android';
  else if (/Linux/i.test(ua)) osLabel = 'Linux';

  let browserLabel = 'Browser';
  if (/Edg\//i.test(ua)) browserLabel = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browserLabel = 'Chrome';
  else if (/Firefox\//i.test(ua)) browserLabel = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browserLabel = 'Safari';

  let type: DeviceCategory = 'desktop';
  if (/iPad|Tablet/i.test(ua)) type = 'tablet';
  else if (/Mobi|Android|iPhone/i.test(ua)) type = 'mobile';

  return {
    name: `${browserLabel} on ${osLabel}`,
    type,
    osLabel,
    browserLabel,
  };
}

/**
 * Generates a deterministic geometric matrix from a room code string
 * for visual QR-style preview rendering in Phase 1.
 */
export function buildPreviewMatrix(seed: string, size = 15): boolean[][] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const matrix: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const drawFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const isBorder = r === 0 || r === 4 || c === 0 || c === 4;
        const isCenter = r === 2 && c === 2;
        matrix[r0 + r][c0 + c] = isBorder || isCenter;
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 5);
  drawFinder(size - 5, 0);

  let state = hash >>> 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inTopLeft = r < 6 && c < 6;
      const inTopRight = r < 6 && c >= size - 6;
      const inBottomLeft = r >= size - 6 && c < 6;
      if (inTopLeft || inTopRight || inBottomLeft) continue;

      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      matrix[r][c] = (state & 1) === 1;
    }
  }

  return matrix;
}
