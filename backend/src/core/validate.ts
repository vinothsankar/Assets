import type { RequestHandler } from 'express';
import type { ZodType, ZodError } from 'zod';
import { AppError } from './errors.js';

export interface ValidateSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

/** Converts zod issues to `{ "path.to.field": "reason" }` (first reason per field wins). */
export function zodFields(error: ZodError, prefix?: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.') || prefix || '_';
    if (!(path in fields)) fields[path] = issue.message;
  }
  return fields;
}

/**
 * Validates and replaces req.body / req.query / req.params with the parsed values.
 * Failures return 400 VALIDATION_ERROR with per-field reasons in details.fields.
 */
export function validate(schemas: ValidateSchemas): RequestHandler {
  return (req, _res, next) => {
    const fields: Record<string, string> = {};
    const parsed: Partial<Record<keyof ValidateSchemas, unknown>> = {};
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (result.success) {
        parsed[part] = result.data;
      } else {
        Object.assign(fields, zodFields(result.error, part));
      }
    }
    if (Object.keys(fields).length > 0) {
      next(AppError.validation(fields));
      return;
    }
    for (const part of ['params', 'query', 'body'] as const) {
      if (part in parsed) {
        Object.defineProperty(req, part, { value: parsed[part], writable: true, configurable: true, enumerable: true });
      }
    }
    next();
  };
}
