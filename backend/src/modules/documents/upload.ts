import type { Request, RequestHandler } from 'express';
import multer from 'multer';
import { AppError } from '../../core/errors.js';
import { appEnv, appPool } from '../../middleware/session.js';
import { PHOTO_MAX_BYTES } from '../../storage/fileValidation.js';
import type { StorageContext, UploadedFile } from './service.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by `singleFileUpload` when a file part named `file` was received. */
    upload?: UploadedFile;
  }
}

const FIELD = 'file';

/**
 * Multipart handling (multer, memory storage): exactly one file part named `file`, size capped
 * while streaming so oversized bodies are cut off. Text fields land in `req.body`.
 * The authoritative type and size checks happen in `validateUpload`.
 */
export function singleFileUpload(kind: 'document' | 'photo'): RequestHandler {
  return (req, res, next) => {
    const env = appEnv(req);
    const limit = kind === 'photo' ? Math.min(PHOTO_MAX_BYTES, env.MAX_UPLOAD_BYTES) : env.MAX_UPLOAD_BYTES;
    const handler = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: limit, files: 1, fields: 5, fieldSize: 1024, parts: 6 },
    }).single(FIELD);
    handler(req, res, (err?: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError(413, 'FILE_TOO_LARGE', `The file exceeds the ${Math.floor(limit / (1024 * 1024))} MB limit`, {
              maxBytes: limit,
            }),
          );
        }
        return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload', { reason: err.code }));
      }
      if (err) {
        // Not multipart / malformed body (busboy errors).
        return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload'));
      }
      if (!req.file) return next(AppError.unprocessable('FILE_REQUIRED', 'A file is required (field "file")'));
      req.upload = { buffer: req.file.buffer, originalName: req.file.originalname };
      next();
    });
  };
}

export function storageContext(req: Request): StorageContext {
  const { user } = req.auth!;
  return {
    pool: appPool(req),
    env: appEnv(req),
    actor: { id: user.id, email: user.email },
    audit: {
      ip: req.ip ?? null,
      userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
      requestId: String(req.id),
    },
  };
}
