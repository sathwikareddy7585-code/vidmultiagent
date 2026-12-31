import { getAuthToken } from './supabase.ts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryable: boolean;
  readonly isNonJson: boolean;
  readonly isMissingEndpoint: boolean;
  readonly isAuthError: boolean;
  readonly isTimeout: boolean;
  readonly isSupabaseClientMode: boolean;

  constructor(options: {
    message: string;
    status: number;
    code: string;
    requestId?: string | null;
    retryable?: boolean;
    isNonJson?: boolean;
    isMissingEndpoint?: boolean;
    isAuthError?: boolean;
    isTimeout?: boolean;
    isSupabaseClientMode?: boolean;
  }) {
    super(options.message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId ?? null;
    this.retryable = Boolean(options.retryable);
    this.isNonJson = Boolean(options.isNonJson);
    this.isMissingEndpoint = Boolean(options.isMissingEndpoint);
    this.isAuthError = Boolean(options.isAuthError);
    this.isTimeout = Boolean(options.isTimeout);
    this.isSupabaseClientMode = Boolean(options.isSupabaseClientMode);
  }
}

export function isJsonContentType(res: Response): boolean {
  const ct = res.headers.get('content-type') || '';
  return ct.toLowerCase().includes('application/json') || ct.toLowerCase().includes('+json');
}

export interface ApiJsonResult<T> {
  status: number;
  ok: boolean;
  requestId: string | null;
  data: T;
  response: Response;
}

export interface ApiRequestOptions extends Omit<RequestInit, 'signal'> {
  timeoutMs?: number;
  requireAuth?: boolean;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Safe centralized JSON parser that never throws raw JSON SyntaxError on
 * HTML or plain-text error pages (e.g. Vercel 404 "The page could not be found").
 */
export async function safeParseJsonResponse<T = Record<string, unknown>>(
  res: Response,
  url: string,
): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const hasJsonHeader = isJsonContentType(res);
  const requestId = res.headers.get('x-request-id');
  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (!hasJsonHeader) {
    if (import.meta.env?.DEV) {
      console.error(`[apiClient] Non-JSON response from ${url} (HTTP ${res.status}, ${contentType}):`, trimmed.slice(0, 200));
    }
    const isMissing = res.status === 404;
    const isVercelNotFound = trimmed.includes('The page could not be found') || trimmed.includes('NOT_FOUND');
    throw new ApiClientError({
      status: res.status,
      code: isMissing || isVercelNotFound ? 'API_ENDPOINT_MISSING' : 'NON_JSON_RESPONSE',
      requestId,
      retryable: isRetryableStatus(res.status),
      isNonJson: true,
      isMissingEndpoint: isMissing || isVercelNotFound,
      isAuthError: res.status === 401 || res.status === 403,
      message: isMissing || isVercelNotFound
        ? `Backend API endpoint "${url}" is not deployed on this host (HTTP ${res.status}). Using direct Supabase persistence.`
        : `Server returned an unexpected non-JSON response for "${url}" (HTTP ${res.status}).`,
    });
  }

  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    if (import.meta.env?.DEV) {
      console.error(`[apiClient] Malformed JSON from ${url} (HTTP ${res.status}):`, trimmed.slice(0, 200));
    }
    throw new ApiClientError({
      status: res.status,
      code: 'MALFORMED_JSON',
      requestId,
      retryable: isRetryableStatus(res.status),
      isNonJson: true,
      message: `Server returned malformed JSON for "${url}" (HTTP ${res.status}).`,
    });
  }
}

/**
 * Centralized authenticated API request helper.
 * Checks status, content-type, timeout, auth expiration, requestId, and missing endpoints.
 */
export async function apiJsonRequest<T = Record<string, unknown>>(
  url: string,
  options: ApiRequestOptions = {},
): Promise<ApiJsonResult<T>> {
  const { timeoutMs = 30_000, requireAuth = true, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);

  if (requireAuth) {
    const token = await getAuthToken();
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (typeof rest.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, { ...rest, headers, signal: controller.signal });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new ApiClientError({
      status: 0,
      code: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      retryable: true,
      isTimeout: isAbort,
      message: isAbort
        ? `Request to "${url}" timed out after ${Math.round(timeoutMs / 1000)}s. Please try again.`
        : 'Network error communicating with AutoCompany backend. Check your connection and retry.',
    });
  } finally {
    clearTimeout(timer);
  }

  const data = await safeParseJsonResponse<T>(res, url);
  const rec = (data ?? {}) as unknown as Record<string, unknown>;
  const requestId =
    (typeof rec.requestId === 'string' && rec.requestId) ||
    res.headers.get('x-request-id') ||
    null;

  if (!res.ok || rec.ok === false || rec.success === false) {
    const errCode = typeof rec?.code === 'string' ? rec.code : `HTTP_${res.status}`;
    const errMsg =
      typeof rec?.error === 'string' && rec.error.trim()
        ? rec.error.trim()
        : res.status === 401
          ? 'Your session has expired. Refresh the page to restore your workspace session.'
          : res.status === 403
            ? 'You do not have permission to perform this action.'
            : res.status === 404
              ? `API endpoint "${url}" was not found (HTTP 404).`
              : res.status === 429
                ? 'Rate limit or Gemini quota reached. Wait briefly and retry.'
                : res.status === 504
                  ? 'The server step timed out before completing. Retry from your saved checkpoint.'
                  : `Request failed with HTTP ${res.status}.`;
    const explicitRetryable = typeof rec?.retryable === 'boolean' ? rec.retryable : isRetryableStatus(res.status);

    throw new ApiClientError({
      status: res.status,
      code: errCode,
      requestId,
      retryable:
        errCode === 'AI_NOT_CONFIGURED' ||
        errCode === 'GEMINI_INVALID_KEY' ||
        errCode === 'GEMINI_MODEL_NOT_FOUND' ||
        errCode === 'SUPABASE_NOT_CONFIGURED'
          ? false
          : explicitRetryable,
      isAuthError: res.status === 401 || res.status === 403,
      isMissingEndpoint: res.status === 404 || errCode === 'API_ENDPOINT_MISSING',
      isSupabaseClientMode:
        errCode === 'SUPABASE_CLIENT_MODE' || rec?.persistenceMode === 'supabase-direct',
      message: errMsg,
    });
  }

  return { status: res.status, ok: true, requestId, data, response: res };
}

/**
 * Bounded retry wrapper with exponential backoff for transient errors (429/502/503/504/network).
 * Never retries 400/401/403/404, invalid key, model-not-found, or AI_NOT_CONFIGURED.
 */
export async function apiJsonRequestWithRetry<T = Record<string, unknown>>(
  url: string,
  options: ApiRequestOptions = {},
  retryOptions: { maxRetries?: number; baseDelayMs?: number } = {},
): Promise<ApiJsonResult<T>> {
  const maxRetries = Math.min(Math.max(retryOptions.maxRetries ?? 2, 0), 3);
  const baseDelayMs = Math.max(retryOptions.baseDelayMs ?? 1200, 200);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await apiJsonRequest<T>(url, options);
    } catch (err) {
      lastErr = err;
      const canRetry =
        attempt < maxRetries &&
        err instanceof ApiClientError &&
        err.retryable &&
        !err.isAuthError &&
        !err.isMissingEndpoint &&
        !err.isSupabaseClientMode &&
        err.status !== 400 &&
        err.status !== 422 &&
        err.code !== 'AI_NOT_CONFIGURED' &&
        err.code !== 'GEMINI_INVALID_KEY' &&
        err.code !== 'GEMINI_PERMISSION_DENIED' &&
        err.code !== 'GEMINI_MODEL_NOT_FOUND' &&
        err.code !== 'SUPABASE_NOT_CONFIGURED';

      if (!canRetry) {
        throw err;
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastErr;
}

export function shouldFallbackToSupabaseClient(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  if (error.isAuthError || error.status === 401 || error.status === 403) return false;
  if (error.status === 400 || error.status === 422) return false;
  return error.isMissingEndpoint || error.isSupabaseClientMode || error.isNonJson;
}
