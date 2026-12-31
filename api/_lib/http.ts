import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { initializeApp, getApps, getApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import type { ZodType } from 'zod';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { resolveGeminiModel } from './model.js';

export interface ServerlessRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  __requestId?: string;
}

export interface ServerlessResponse extends ServerResponse {
  status?: (code: number) => ServerlessResponse;
  json?: (payload: unknown) => void;
}

export interface ApiEnvelope<T = unknown> {
  ok: boolean;
  success: boolean;
  requestId: string;
  data?: T;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const projectId = process.env['FIREBASE_PROJECT_ID']?.trim() || firebaseConfig.projectId;
const firestoreDatabaseId =
  process.env['VITE_FIREBASE_FIRESTORE_DATABASE_ID']?.trim() || firebaseConfig.firestoreDatabaseId;

let cachedAdminApp: App | null = null;
let cachedAdminAuth: Auth | null = null;

function getAdminAuth(): Auth {
  if (cachedAdminAuth) return cachedAdminAuth;
  cachedAdminApp = getApps().length ? getApp() : initializeApp({ projectId });
  cachedAdminAuth = getAuth(cachedAdminApp);
  return cachedAdminAuth;
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function getRequestId(req: ServerlessRequest): string {
  if (req.__requestId) return req.__requestId;
  const header = req.headers?.['x-request-id'];
  const headerVal = Array.isArray(header) ? header[0] : header;
  const id =
    typeof headerVal === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(headerVal.trim())
      ? headerVal.trim()
      : `req_${randomUUID()}`;
  req.__requestId = id;
  return id;
}

export function getPublicMeta() {
  return {
    projectId,
    firestoreDatabaseId,
    aiConfigured: Boolean(process.env['GEMINI_API_KEY']?.trim()),
    aiModel: resolveGeminiModel(),
  };
}

export function logEvent(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown> = {}) {
  const safe = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    runtime: 'vercel-serverless',
    ...meta,
  });
  if (level === 'error') console.error(safe);
  else if (level === 'warn') console.warn(safe);
  else console.log(safe);
}

export function sendJson(
  res: ServerlessResponse,
  statusCode: number,
  payload: Record<string, unknown>,
  requestId?: string,
): void {
  if (res.writableEnded || res.headersSent) return;
  const rid = requestId || (typeof payload.requestId === 'string' ? payload.requestId : `req_${randomUUID()}`);
  const ok = statusCode >= 200 && statusCode < 400 && payload.ok !== false && payload.success !== false;
  const normalized: Record<string, unknown> = {
    ...payload,
    ok,
    success: ok,
    requestId: rid,
  };
  if (ok && normalized.data === undefined) {
    normalized.data = payload.data !== undefined ? payload.data : undefined;
  }
  if (!ok) {
    if (typeof normalized.code !== 'string' || !normalized.code) {
      normalized.code = `HTTP_${statusCode}`;
    }
    if (typeof normalized.error !== 'string' || !normalized.error) {
      normalized.error = `Request failed with HTTP ${statusCode}.`;
    }
  }

  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Request-Id', rid);
  res.end(JSON.stringify(normalized));
}

export function sendError(
  req: ServerlessRequest,
  res: ServerlessResponse,
  statusCode: number,
  code: string,
  error: string,
  extra: Record<string, unknown> = {},
): void {
  sendJson(
    res,
    statusCode,
    {
      ok: false,
      success: false,
      code,
      error,
      ...extra,
    },
    getRequestId(req),
  );
}

export function sendSuccess<T extends Record<string, unknown>>(
  req: ServerlessRequest,
  res: ServerlessResponse,
  statusCode: number,
  data: T,
): void {
  sendJson(
    res,
    statusCode,
    {
      ok: true,
      success: true,
      data,
      ...data,
    },
    getRequestId(req),
  );
}

export function allowMethod(req: ServerlessRequest, res: ServerlessResponse, methods: string[]): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (!methods.includes(method)) {
    res.setHeader('Allow', methods.join(', '));
    sendError(req, res, 405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed.`);
    return false;
  }
  return true;
}

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

export async function readJsonBody(req: ServerlessRequest, maxBytes = 256_000): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    const encoded = JSON.stringify(req.body);
    if (Buffer.byteLength(encoded, 'utf8') > maxBytes) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds maximum allowed size.');
    }
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds maximum allowed size.');
    }
    try {
      const parsed = JSON.parse(req.body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'INVALID_JSON', 'Invalid JSON request body.');
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds maximum allowed size.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'INVALID_BODY', 'Request body must be a JSON object.'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', 'Invalid JSON request body.'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'BODY_READ_ERROR', 'Failed to read request body.')));
  });
}

export async function verifyBearerToken(
  req: ServerlessRequest,
  res: ServerlessResponse,
): Promise<DecodedIdToken | null> {
  const authHeader = req.headers?.['authorization'];
  const headerStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!headerStr || !headerStr.startsWith('Bearer ')) {
    sendError(req, res, 401, 'AUTH_REQUIRED', 'Authentication required.');
    return null;
  }
  const token = headerStr.slice('Bearer '.length).trim();
  if (!token) {
    sendError(req, res, 401, 'AUTH_TOKEN_MISSING', 'Authentication token missing.');
    return null;
  }
  let adminAuth: Auth;
  try {
    adminAuth = getAdminAuth();
  } catch (initErr) {
    logEvent('error', 'firebase_admin_init_failed', {
      requestId: getRequestId(req),
      message: initErr instanceof Error ? initErr.message : String(initErr),
    });
    sendError(req, res, 500, 'AUTH_INIT_FAILED', 'Server authentication verifier failed to initialize.');
    return null;
  }

  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    logEvent('warn', 'auth_token_verification_failed', { requestId: getRequestId(req) });
    sendError(req, res, 401, 'AUTH_INVALID_TOKEN', 'Invalid or expired authentication session.');
    return null;
  }
}

export function sanitizeUntrustedBlock(input: string, maxLen = 4000): string {
  return String(input ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/<\/?untrusted_project_context/gi, '<_untrusted_project_context')
    .slice(0, maxLen)
    .trim();
}

export interface ClassifiedGeminiError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

export function classifyGeminiError(error: unknown, fallbackModel?: string): ClassifiedGeminiError {
  const statusHint = typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status
    : undefined;
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown AI error');
  const lower = raw.toLowerCase();

  if (lower.includes('timed out') || lower.includes('deadline_exceeded') || lower.includes('etimedout') || statusHint === 504) {
    return {
      status: 504,
      code: 'AI_TIMEOUT',
      message: 'The AI step exceeded the serverless time budget. Your checkpoint is saved — resume or retry this step.',
      retryable: true,
    };
  }
  if (
    statusHint === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too_many_requests') ||
    lower.includes('quota')
  ) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Gemini quota or rate limit reached. Saved workflow progress remains intact; retry after cooldown.',
      retryable: true,
    };
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthenticated') ||
    statusHint === 401
  ) {
    return {
      status: 400,
      code: 'GEMINI_INVALID_KEY',
      message: 'The configured GEMINI_API_KEY was rejected by the Gemini API. Verify it in server environment variables.',
      retryable: false,
    };
  }
  if (lower.includes('permission_denied') || statusHint === 403) {
    return {
      status: 403,
      code: 'GEMINI_PERMISSION_DENIED',
      message: 'The configured GEMINI_API_KEY does not have permission for this model or API endpoint.',
      retryable: false,
    };
  }
  if (
    statusHint === 404 ||
    lower.includes('model not found') ||
    lower.includes('is not found') ||
    lower.includes('unsupported model') ||
    (lower.includes('not_found') && lower.includes('model'))
  ) {
    return {
      status: 404,
      code: 'GEMINI_MODEL_NOT_FOUND',
      message: `The configured Gemini model${fallbackModel ? ` ("${fallbackModel}")` : ''} is unavailable or unsupported for this API key.`,
      retryable: false,
    };
  }
  if (lower.includes('empty model response') || lower.includes('invalid structured') || lower.includes('unexpected token')) {
    return {
      status: 502,
      code: 'AI_INVALID_OUTPUT',
      message: 'The model returned malformed or incomplete structured output. Retry this step from the saved checkpoint.',
      retryable: true,
    };
  }

  return {
    status: 502,
    code: 'AI_STEP_FAILED',
    message: 'AI workflow step failed. Your checkpoint is saved and can be retried.',
    retryable: true,
  };
}

export function parseGeminiJson<T>(rawText: string, schema: ZodType<T>): T {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    throw new Error('Empty model response.');
  }
  const cleaned = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Invalid structured JSON response from model.');
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(`Invalid structured output schema: ${validated.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  return validated.data;
}
