/**
 * Structured application error and response helpers.
 */

export class AppError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function errorResponse(err) {
  if (err instanceof AppError) {
    const body = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    return jsonResponse(body, err.status);
  }

  // Handle SQLite & Postgres unique constraint errors safely without leaking SQL structure
  const msg = err instanceof Error ? err.message : String(err);
  if (err?.code === '23505' || msg.includes('UNIQUE constraint failed') || msg.includes('duplicate key value')) {
    return jsonResponse(
      {
        error: {
          code: 'CONFLICT',
          message: 'A unique constraint prevented this operation because the resource already exists.',
        },
      },
      409,
    );
  }

  console.error(JSON.stringify({ level: 'error', message: 'unhandled_api_error', error: msg }));
  return jsonResponse(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred. Please try again.',
      },
    },
    500,
  );
}
