import { FileCategory, QueuedFile } from '../types/transfer.ts';
import { detectFileCategory } from './formatters.ts';

export interface ScannedFolderResult {
  files: QueuedFile[];
  emptyFolders: string[];
  cancelled?: boolean;
  unsupported?: boolean;
}

const MAX_RELATIVE_PATH_LENGTH = 480;
const MAX_SEGMENT_LENGTH = 220;

/**
 * Strictly sanitize a relative path from browser directory pickers or remote peers.
 * Blocks path traversal (`..`), leading slashes, backslashes, and control characters.
 */
export function sanitizeRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\\/g, '/')
    .trim();

  if (!normalized) return '';

  const safeSegments: string[] = [];
  for (const segment of normalized.split('/')) {
    const trimmed = segment.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') continue;
    safeSegments.push(trimmed.slice(0, MAX_SEGMENT_LENGTH));
  }

  return safeSegments.join('/').slice(0, MAX_RELATIVE_PATH_LENGTH);
}

export function extractTopFolderName(relativePath?: string): string | undefined {
  if (!relativePath) return undefined;
  const idx = relativePath.indexOf('/');
  if (idx <= 0) return undefined;
  return relativePath.slice(0, idx);
}

export function buildFileDedupeKey(file: File, relativePath?: string): string {
  const pathPart = relativePath && relativePath.length > 0 ? relativePath : file.name;
  return `${pathPart}::${file.size}::${file.lastModified}`;
}

export function mapFileToQueuedFile(
  file: File,
  explicitRelativePath?: string,
  createPreview = true
): QueuedFile {
  const rawRel =
    explicitRelativePath ||
    (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
    '';
  const sanitizedRel = sanitizeRelativePath(rawRel);
  const relativePath =
    sanitizedRel && sanitizedRel !== file.name ? sanitizedRel : undefined;
  const folderName = extractTopFolderName(relativePath);
  const category: FileCategory = detectFileCategory(file.type, file.name);
  const previewUrl =
    createPreview && category === 'image' && typeof URL !== 'undefined' && URL.createObjectURL
      ? URL.createObjectURL(file)
      : undefined;

  return {
    id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    name: file.name,
    relativePath,
    folderName,
    dedupeKey: buildFileDedupeKey(file, relativePath),
    size: file.size,
    type: file.type,
    category,
    previewUrl,
    addedAt: Date.now(),
  };
}

export function scanFileListWithPaths(
  incoming: FileList | File[],
  createPreview = true
): QueuedFile[] {
  const list = Array.from(incoming);
  return list.map((f) => mapFileToQueuedFile(f, undefined, createPreview));
}

function readAllDirectoryEntries(
  reader: FileSystemDirectoryReader
): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: FileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(entries);
          } else {
            entries.push(...batch);
            readBatch();
          }
        },
        (err) => reject(err)
      );
    };
    readBatch();
  });
}

function readFileFromEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

async function traverseEntry(
  entry: FileSystemEntry,
  prefixPath: string,
  filesOut: QueuedFile[],
  emptyFoldersOut: string[]
): Promise<void> {
  const cleanName = sanitizeRelativePath(entry.name);
  if (!cleanName) return;
  const currentPath = prefixPath ? `${prefixPath}/${cleanName}` : cleanName;

  if (entry.isFile) {
    const file = await readFileFromEntry(entry as FileSystemFileEntry);
    filesOut.push(mapFileToQueuedFile(file, currentPath, true));
    return;
  }

  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();
    const children = await readAllDirectoryEntries(reader);
    if (children.length === 0) {
      emptyFoldersOut.push(currentPath);
      return;
    }
    for (const child of children) {
      await traverseEntry(child, currentPath, filesOut, emptyFoldersOut);
    }
  }
}

/**
 * Extracts files and nested folders (including empty folders when exposed by browser)
 * from a DataTransfer drop event.
 */
export async function extractFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<ScannedFolderResult> {
  const items = Array.from(dataTransfer.items || []);
  const entries: FileSystemEntry[] = [];

  for (const item of items) {
    const withEntry = item as DataTransferItem & {
      webkitGetAsEntry?: () => FileSystemEntry | null;
    };
    if (typeof withEntry.webkitGetAsEntry === 'function') {
      const entry = withEntry.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const filesOut: QueuedFile[] = [];
    const emptyFoldersOut: string[] = [];
    for (const entry of entries) {
      await traverseEntry(entry, '', filesOut, emptyFoldersOut);
    }
    return {
      files: filesOut,
      emptyFolders: Array.from(new Set(emptyFoldersOut)),
    };
  }

  return {
    files: scanFileListWithPaths(dataTransfer.files || [], true),
    emptyFolders: [],
  };
}

interface FsHandleLike {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<FsHandleLike>;
}

async function traverseDirectoryHandle(
  handle: FsHandleLike,
  prefixPath: string,
  filesOut: QueuedFile[],
  emptyFoldersOut: string[]
): Promise<void> {
  const cleanName = sanitizeRelativePath(handle.name);
  if (!cleanName) return;
  const currentPath = prefixPath ? `${prefixPath}/${cleanName}` : cleanName;

  if (handle.kind === 'file' && typeof handle.getFile === 'function') {
    const file = await handle.getFile();
    filesOut.push(mapFileToQueuedFile(file, currentPath, true));
    return;
  }

  if (handle.kind === 'directory' && typeof handle.values === 'function') {
    let childCount = 0;
    for await (const child of handle.values()) {
      childCount += 1;
      await traverseDirectoryHandle(child, currentPath, filesOut, emptyFoldersOut);
    }
    if (childCount === 0) {
      emptyFoldersOut.push(currentPath);
    }
  }
}

/**
 * Attempts modern File System Access API `showDirectoryPicker` (preserving empty folders
 * and nested directories), signaling `{ unsupported: true }` if unavailable or blocked
 * inside a sandboxed frame so callers can trigger `<input webkitdirectory>`.
 */
export async function pickDirectoryWithFallback(): Promise<ScannedFolderResult> {
  if (typeof window === 'undefined') {
    return { files: [], emptyFolders: [], unsupported: true };
  }

  const win = window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FsHandleLike>;
  };

  if (typeof win.showDirectoryPicker !== 'function') {
    return { files: [], emptyFolders: [], unsupported: true };
  }

  try {
    const rootHandle = await win.showDirectoryPicker({ mode: 'read' });
    const filesOut: QueuedFile[] = [];
    const emptyFoldersOut: string[] = [];
    await traverseDirectoryHandle(rootHandle, '', filesOut, emptyFoldersOut);
    return {
      files: filesOut,
      emptyFolders: Array.from(new Set(emptyFoldersOut)),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { files: [], emptyFolders: [], cancelled: true };
    }
    return { files: [], emptyFolders: [], unsupported: true };
  }
}
