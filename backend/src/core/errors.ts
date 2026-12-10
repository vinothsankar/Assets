/** Application error with a stable machine-readable code. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static notFound(code = 'NOT_FOUND', message = 'Resource not found', details?: Record<string, unknown>) {
    return new AppError(404, code, message, details);
  }

  static conflict(code: string, message: string, details?: Record<string, unknown>) {
    return new AppError(409, code, message, details);
  }

  static unprocessable(code: string, message: string, details?: Record<string, unknown>) {
    return new AppError(422, code, message, details);
  }

  static validation(fields: Record<string, string>, message = 'Validation failed') {
    return new AppError(400, 'VALIDATION_ERROR', message, { fields });
  }
}
