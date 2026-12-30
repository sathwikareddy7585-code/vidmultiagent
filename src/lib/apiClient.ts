import { getAuthToken } from './firebase.ts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isNonJson: boolean;
  readonly isMissingEndpoint: boolean;
  readonly isAuthError: boolean;
  readonly isTimeout: boolean;
  readonly isFirestoreClientMode: boolean;

  constructor(options: {
    message: string;
    status: number;
    code: string;
    isNonJson?: boolean;
    isMissingEndpoint?: boolean;
    isAuthError?: boolean;
    isTimeout?: boolean;
    isFirestoreClientMode?: boolean;
  }) {
    super(options.message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.isNonJson = Boolean(options.isNonJson);
    this.isMissingEndpoint = Boolean(options.isMissingEndpoint);
    this.isAuthError = Boolean(options.isAuthError);
    this.isTimeout = Boolean(options.isTimeout);
    this.isFirestoreClientMode = Boolean(options.isFirestoreClientMode);
  }
}

export function isJsonContentType(res: Response): boolean {
  const ct = res.headers.get('content-type') || '';
  return ct.toLowerCase().includes('application/json') || ct.toLowerCase().includes('+json');
}

export interface ApiJsonResult<T> {
  status: number;
  ok: boolean;
  data: T;
  response: Response;
}

export interface ApiRequestOptions extends Omit<RequestInit, 'signal'> {
  timeoutMs?: number;
  requireAuth?: boolean;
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
      isNonJson: true,
      isMissingEndpoint: isMissing || isVercelNotFound,
      isAuthError: res.status === 401 || res.status === 403,
      message: isMissing || isVercelNotFound
        ? `Backend API endpoint "${url}" is not deployed on this host (HTTP ${res.status}). Switching to direct Cloud Firestore persistence.`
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
      isNonJson: true,
      message: `Server returned malformed JSON for "${url}" (HTTP ${res.status}).`,
    });
  }
}

/**
 * Centralized authenticated API request helper.
 * Checks status, content-type, timeout, auth expiration, and missing endpoints.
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
      isTimeout: isAbort,
      message: isAbort
        ? `Request to "${url}" timed out after ${Math.round(timeoutMs / 1000)}s. Please try again.`
        : 'Network error communicating with AutoCompany backend. Check your connection and retry.',
    });
  } finally {
    clearTimeout(timer);
  }

  const data = await safeParseJsonResponse<T>(res, url);

  if (!res.ok) {
    const rec = data as unknown as Record<string, unknown>;
    const errCode = typeof rec?.code === 'string' ? rec.code : `HTTP_${res.status}`;
    const errMsg =
      typeof rec?.error === 'string' && rec.error.trim()
        ? rec.error.trim()
        : res.status === 401
          ? 'Your session has expired. Please sign in again.'
          : res.status === 403
            ? 'You do not have permission to perform this action.'
            : res.status === 404
              ? `API endpoint "${url}" was not found (HTTP 404).`
              : `Request failed with HTTP ${res.status}.`;

    throw new ApiClientError({
      status: res.status,
      code: errCode,
      isAuthError: res.status === 401 || res.status === 403,
      isMissingEndpoint: res.status === 404,
      isFirestoreClientMode: errCode === 'FIRESTORE_CLIENT_MODE' || rec?.persistenceMode === 'firestore-direct',
      message: errMsg,
    });
  }

  return { status: res.status, ok: true, data, response: res };
}

export function shouldFallbackToFirestoreClient(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  return error.isMissingEndpoint || error.isFirestoreClientMode || (error.isNonJson && error.status === 404);
}
