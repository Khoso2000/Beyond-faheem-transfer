import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { sanitizeRelativePath } from './folderScanner.ts';

export interface ZipSourceEntry {
  fileName: string;
  relativePath?: string;
  blob: Blob;
}

export interface ZipBuildResult {
  blob: Blob;
  archiveName: string;
  fileCount: number;
  emptyFolderCount: number;
  totalBytes: number;
}

const STREAM_SLICE_BYTES = 64 * 1024; // 64 KB slice streaming for low RAM usage

const PRECOMPRESSED_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'mp4',
  'mov',
  'mkv',
  'webm',
  'mp3',
  'aac',
  'ogg',
  'zip',
  'rar',
  '7z',
  'gz',
  'br',
  'zst',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
]);

function shouldStoreWithoutDeflate(path: string): boolean {
  const parts = path.split('.');
  if (parts.length < 2) return false;
  const ext = parts[parts.length - 1].toLowerCase();
  return PRECOMPRESSED_EXTENSIONS.has(ext);
}

/**
 * Generates collision-free archive paths (`folder/photo (1).jpg`, etc.) while
 * preserving folder hierarchy and file extensions.
 */
export function deduplicateZipPath(
  candidatePath: string,
  usedPaths: Set<string>
): string {
  const clean = sanitizeRelativePath(candidatePath) || 'unnamed-file';
  if (!usedPaths.has(clean)) {
    usedPaths.add(clean);
    return clean;
  }

  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx + 1) : '';
  const baseName = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const dotIdx = baseName.lastIndexOf('.');
  const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  const ext = dotIdx > 0 ? baseName.slice(dotIdx) : '';

  let counter = 1;
  while (counter < 10_000) {
    const nextPath = `${dir}${stem} (${counter})${ext}`;
    if (!usedPaths.has(nextPath)) {
      usedPaths.add(nextPath);
      return nextPath;
    }
    counter += 1;
  }

  const fallback = `${dir}${stem}-${Date.now()}${ext}`;
  usedPaths.add(fallback);
  return fallback;
}

/**
 * Streams multiple Blobs slice-by-slice into a ZIP archive using `fflate` without
 * reading all uncompressed files into memory at once.
 */
export async function buildZipBlobFromEntries(
  entries: ZipSourceEntry[],
  archiveName = 'beyond-faheem-transfer.zip',
  emptyFolders: string[] = []
): Promise<ZipBuildResult> {
  const outputChunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;

  let zipError: Error | null = null;
  const zip = new Zip((err, data) => {
    if (err) {
      zipError = err;
      return;
    }
    if (data && data.byteLength > 0) {
      const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
      copy.set(data);
      outputChunks.push(copy);
    }
  });

  const usedPaths = new Set<string>();
  const addedDirs = new Set<string>();

  for (const item of entries) {
    if (zipError) throw zipError;

    const rawPath = item.relativePath || item.fileName;
    const entryPath = deduplicateZipPath(rawPath, usedPaths);
    const parentSlash = entryPath.lastIndexOf('/');
    if (parentSlash > 0) {
      addedDirs.add(entryPath.slice(0, parentSlash));
    }

    const stream = shouldStoreWithoutDeflate(entryPath)
      ? new ZipPassThrough(entryPath)
      : new ZipDeflate(entryPath, { level: 1 });

    zip.add(stream);

    const blob = item.blob;
    const size = blob.size;
    totalBytes += size;

    if (size === 0) {
      stream.push(new Uint8Array(0), true);
      continue;
    }

    let offset = 0;
    while (offset < size) {
      if (zipError) throw zipError;
      const nextEnd = Math.min(offset + STREAM_SLICE_BYTES, size);
      const buf = await blob.slice(offset, nextEnd).arrayBuffer();
      const isLast = nextEnd >= size;
      stream.push(new Uint8Array(buf), isLast);
      offset = nextEnd;
    }
  }

  let emptyFolderCount = 0;
  for (const folder of emptyFolders) {
    const cleanDir = sanitizeRelativePath(folder);
    if (!cleanDir) continue;
    const hasFileInside = Array.from(addedDirs).some(
      (d) => d === cleanDir || d.startsWith(`${cleanDir}/`)
    );
    if (hasFileInside) continue;
    const dirKey = `${cleanDir}/`;
    if (!usedPaths.has(dirKey)) {
      usedPaths.add(dirKey);
      const dirEntry = new ZipPassThrough(dirKey);
      zip.add(dirEntry);
      dirEntry.push(new Uint8Array(0), true);
      emptyFolderCount += 1;
    }
  }

  zip.end();
  if (zipError) throw zipError;

  const zipBlob = new Blob(outputChunks, { type: 'application/zip' });
  outputChunks.length = 0;

  return {
    blob: zipBlob,
    archiveName: archiveName.endsWith('.zip') ? archiveName : `${archiveName}.zip`,
    fileCount: entries.length,
    emptyFolderCount,
    totalBytes,
  };
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15_000);
}
