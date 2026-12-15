import { DomainError } from '@m-ai-blog/core';
import { unzipSync } from 'fflate';

// Reading zip archives (uploads and GitHub archives) without trusting them: size and entry limits,
// declared sizes summed before anything is inflated (fflate never inflates past the declared size),
// and entry names that could escape the archive root rejected outright.

export interface ArchiveLimits {
  /** Size of the zip itself. */
  maxBytes: number;
  /** Number of entries, directories included. */
  maxFiles: number;
  /** Sum of the declared uncompressed sizes of the extracted entries. */
  maxUncompressedBytes: number;
}

const unsafe = (name: string) =>
  new DomainError('validation', `the zip contains an unsafe path: ${name.slice(0, 200)}`, {
    reason: 'unsafe_path',
  });

function hasControlOrBackslash(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code === 0x5c || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Normalized relative path of an entry, null for directories. Throws on names that are absolute,
 * contain "..", backslashes, drive letters or control characters.
 */
export function entryPath(name: string): string | null {
  if (name === '' || hasControlOrBackslash(name)) throw unsafe(name);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw unsafe(name);
  const segments = name.split('/');
  const isDirectory = segments.at(-1) === '';
  const parts = isDirectory ? segments.slice(0, -1) : segments;
  if (parts.some((s) => s === '..' || s === '.' || s === '')) throw unsafe(name);
  return isDirectory ? null : parts.join('/');
}

/**
 * Extracts the entries `wanted` selects (paths relative to the archive root; a single top-level
 * directory, as in GitHub archives, is stripped).
 */
export function readArchive(
  bytes: Uint8Array,
  limits: ArchiveLimits,
  wanted: (path: string) => boolean,
): Map<string, Uint8Array> {
  if (bytes.byteLength > limits.maxBytes) {
    throw new DomainError('payload_too_large', `the zip is larger than ${limits.maxBytes} bytes`, {
      reason: 'archive_too_large',
    });
  }
  // Pass 1: names only (nothing is inflated) to validate paths and find a common root.
  const names: string[] = [];
  try {
    unzipSync(bytes, {
      filter(file) {
        if (names.length >= limits.maxFiles) {
          throw new DomainError('validation', `the zip has more than ${limits.maxFiles} files`, {
            reason: 'too_many_files',
          });
        }
        names.push(file.name);
        return false;
      },
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError('validation', 'the file is not a valid zip archive', {
      reason: 'invalid_archive',
    });
  }
  const files = names.map(entryPath).filter((p): p is string => p !== null);
  const firstSegments = new Set(files.map((p) => p.split('/')[0]));
  const root =
    firstSegments.size === 1 && files.every((p) => p.includes('/'))
      ? `${[...firstSegments][0]}/`
      : '';
  const relative = (name: string): string | null => {
    const path = entryPath(name);
    if (path === null || !path.startsWith(root)) return null;
    return path.slice(root.length);
  };

  // Pass 2: inflate the wanted entries, bounded by their declared sizes.
  let total = 0;
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(bytes, {
      filter(file) {
        const path = relative(file.name);
        if (path === null || !wanted(path)) return false;
        total += file.originalSize;
        if (total > limits.maxUncompressedBytes) {
          throw new DomainError(
            'payload_too_large',
            `the extracted files would exceed ${limits.maxUncompressedBytes} bytes`,
            { reason: 'archive_too_large' },
          );
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError('validation', 'the zip archive could not be read', {
      reason: 'invalid_archive',
    });
  }
  const out = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(extracted)) {
    const path = relative(name);
    if (path !== null) out.set(path, data);
  }
  return out;
}
