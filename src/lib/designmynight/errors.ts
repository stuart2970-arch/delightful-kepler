export type DesignMyNightErrorCode =
  | 'auth'
  | 'rate_limit'
  | 'validation'
  | 'not_found'
  | 'server'
  | 'network'
  | 'timeout'
  | 'config';

export type DesignMyNightRateLimitInfo = {
  limit: number | null;
  remaining: number | null;
  reset: string | null;
  retryAfter: string | null;
};

export class DesignMyNightError extends Error {
  readonly code: DesignMyNightErrorCode;
  readonly status: number | null;
  readonly rateLimit: DesignMyNightRateLimitInfo | null;

  constructor(
    code: DesignMyNightErrorCode,
    message: string,
    options?: {
      status?: number | null;
      rateLimit?: DesignMyNightRateLimitInfo | null;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DesignMyNightError';
    this.code = code;
    this.status = options?.status ?? null;
    this.rateLimit = options?.rateLimit ?? null;
  }
}

export function isDesignMyNightError(error: unknown): error is DesignMyNightError {
  return error instanceof DesignMyNightError;
}
