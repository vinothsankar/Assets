import path from 'node:path';
import { AppError } from '../core/errors.js';

export type AllowedMime = 'application/pdf' | 'image/png' | 'image/jpeg';

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

const EXTENSIONS: Record<AllowedMime, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
};

/** Detects the type from the leading bytes only; never trusts the client-declared type. */
export function sniffMime(buf: Buffer): AllowedMime | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

export interface UploadRules {
  /** Allowed types; photos are images only. */
  allowed: readonly AllowedMime[];
  maxBytes: number;
}

export function documentRules(maxBytes: number): UploadRules {
  return { allowed: ['application/pdf', 'image/png', 'image/jpeg'], maxBytes };
}

export function photoRules(maxBytes: number): UploadRules {
  return { allowed: ['image/png', 'image/jpeg'], maxBytes: Math.min(PHOTO_MAX_BYTES, maxBytes) };
}

/** Strips any path and control characters from the client file name; bounded length. */
export function safeFileName(name: string): string {
  const noControl = [...path.basename(name.replace(/\\/g, '/'))]
    .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
    .join('');
  const base = noControl.trim();
  return (base || 'file').slice(0, 200);
}

/** Returns the verified mime type or throws an AppError describing the rejection. */
export function validateUpload(file: { buffer: Buffer; originalName: string }, rules: UploadRules): AllowedMime {
  const size = file.buffer.length;
  if (size === 0) throw AppError.unprocessable('FILE_EMPTY', 'The uploaded file is empty');
  if (size > rules.maxBytes) {
    throw new AppError(413, 'FILE_TOO_LARGE', `The file exceeds the ${Math.floor(rules.maxBytes / (1024 * 1024))} MB limit`, {
      maxBytes: rules.maxBytes,
    });
  }
  const mime = sniffMime(file.buffer);
  if (!mime || !rules.allowed.includes(mime)) {
    throw new AppError(415, 'INVALID_FILE_TYPE', 'Only PDF, PNG and JPG files are accepted', {
      allowed: rules.allowed,
    });
  }
  const ext = path.extname(file.originalName).toLowerCase();
  if (!EXTENSIONS[mime].includes(ext)) {
    throw AppError.unprocessable('FILE_EXTENSION_MISMATCH', 'The file extension does not match the file content');
  }
  return mime;
}
