import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ZodType } from 'zod';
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

export interface VerifiedUser {
  uid: string;
  email: string | null;
  name: string | null;
  isAnonymous: boolean;
  email_verified: boolean;
  auth_time: number;
  role: string;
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

function stripQuotes(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function readSupabaseUrl(): string {
  return stripQuotes(
    process.env['VITE_SUPABASE_URL'] ||
      process.env['SUPABASE_URL'] ||
      process.env['NEXT_PUBLIC_SUPABASE_URL'] ||
      '',
  );
}

function readSupabasePublishableKey(): string {
  return stripQuotes(
    process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] ||
      process.env['VITE_SUPABASE_ANON_KEY'] ||
      process.env['SUPABASE_PUBLISHABLE_KEY'] ||
      process.env['SUPABASE_ANON_KEY'] ||
      process.env['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] ||
      process.env['NEXT_PUBLIC_SUPABASE_ANON_KEY'] ||
      '',
  );
}

function readSupabaseServiceRoleKey(): string {
  return stripQuotes(
    process.env['SUPABASE_SERVICE_ROLE_KEY'] ||
      process.env['SUPABASE_SERVICE_ROLE'] ||
      '',
  );
}

function isPlaceholderValue(value: string): boolean {
  if (!value) return true;
  const lower = value.toLowerCase();
  return (
    lower.includes('your_project_ref') ||
    lower.includes('your_supabase_') ||
    lower.includes('your-project') ||
    lower.includes('your-anon-key') ||
    lower.includes('your-publishable-key') ||
    lower.includes('example.supabase.co') ||
    lower === 'undefined' ||
    lower === 'null'
  );
}

function decodeJwtRole(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { role?: unknown };
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

export interface PublicSupabaseConfigIssue {
  field: 'url' | 'key';
  code: 'MISSING' | 'PLACEHOLDER' | 'MALFORMED_URL' | 'SECRET_KEY_BLOCKED' | 'INVALID_KEY';
  envVar: string;
  message: string;
}

export interface PublicSupabaseConfig {
  configured: boolean;
  url: string;
  publishableKey: string;
  projectRef: string;
  missingVars: string[];
  issues: PublicSupabaseConfigIssue[];
}

/**
 * Returns ONLY public browser-safe Supabase settings (project URL + publishable/anon key).
 * Never returns SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SERVICE_ROLE, GEMINI_API_KEY, or WORKER_CRON_SECRET.
 */
export function getPublicSupabaseConfig(): PublicSupabaseConfig {
  const rawUrl = readSupabaseUrl();
  const rawKey = readSupabasePublishableKey();
  const issues: PublicSupabaseConfigIssue[] = [];
  const missingVars: string[] = [];

  let safeUrl = '';
  let safeKey = '';

  if (!rawUrl) {
    missingVars.push('VITE_SUPABASE_URL');
    issues.push({
      field: 'url',
      code: 'MISSING',
      envVar: 'VITE_SUPABASE_URL',
      message: 'VITE_SUPABASE_URL (or SUPABASE_URL) is not set in the server or build environment.',
    });
  } else if (isPlaceholderValue(rawUrl)) {
    missingVars.push('VITE_SUPABASE_URL');
    issues.push({
      field: 'url',
      code: 'PLACEHOLDER',
      envVar: 'VITE_SUPABASE_URL',
      message: 'VITE_SUPABASE_URL still contains a placeholder example value instead of your real Supabase Project URL.',
    });
  } else if (rawUrl.startsWith('sb_publishable_') || rawUrl.startsWith('sb_secret_') || rawUrl.startsWith('eyJ')) {
    issues.push({
      field: 'url',
      code: 'MALFORMED_URL',
      envVar: 'VITE_SUPABASE_URL',
      message:
        'VITE_SUPABASE_URL contains a Supabase API key instead of a Project URL. Move the sb_publishable_... key to VITE_SUPABASE_PUBLISHABLE_KEY and set VITE_SUPABASE_URL to https://<your-project-ref>.supabase.co (keep any sb_secret_... key server-side only).',
    });
  } else {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Protocol must be https://');
      }
      if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
        throw new Error('Invalid hostname');
      }
      if (parsed.hostname === 'supabase.com' && parsed.pathname.includes('/dashboard')) {
        issues.push({
          field: 'url',
          code: 'MALFORMED_URL',
          envVar: 'VITE_SUPABASE_URL',
          message:
            'VITE_SUPABASE_URL points to the Supabase Dashboard web page instead of the Project API URL (expected https://<project-ref>.supabase.co).',
        });
      } else {
        // Normalize trailing slash and strip accidental /rest/v1 or /auth/v1 suffix
        safeUrl = `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      issues.push({
        field: 'url',
        code: 'MALFORMED_URL',
        envVar: 'VITE_SUPABASE_URL',
        message: 'VITE_SUPABASE_URL is not a valid URL. Expected format: https://<project-ref>.supabase.co',
      });
    }
  }

  if (!rawKey) {
    missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY');
    issues.push({
      field: 'key',
      code: 'MISSING',
      envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
      message: 'VITE_SUPABASE_PUBLISHABLE_KEY (or VITE_SUPABASE_ANON_KEY) is not set in the server or build environment.',
    });
  } else if (isPlaceholderValue(rawKey)) {
    missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY');
    issues.push({
      field: 'key',
      code: 'PLACEHOLDER',
      envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
      message: 'VITE_SUPABASE_PUBLISHABLE_KEY still contains a placeholder value.',
    });
  } else {
    const jwtRole = decodeJwtRole(rawKey);
    if (rawKey.startsWith('sb_secret_') || jwtRole === 'service_role') {
      issues.push({
        field: 'key',
        code: 'SECRET_KEY_BLOCKED',
        envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
        message:
          'Refused to expose a Supabase secret / service_role key to the browser. Use the public Publishable (sb_publishable_...) or anon key instead.',
      });
    } else if (/\s/.test(rawKey) || rawKey.length < 20) {
      issues.push({
        field: 'key',
        code: 'INVALID_KEY',
        envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
        message: 'VITE_SUPABASE_PUBLISHABLE_KEY appears truncated or contains invalid whitespace.',
      });
    } else {
      safeKey = rawKey;
    }
  }

  const configured = Boolean(safeUrl && safeKey && issues.length === 0);
  return {
    configured,
    url: configured ? safeUrl : '',
    publishableKey: configured ? safeKey : '',
    projectRef: safeUrl ? extractProjectRef(safeUrl) : 'unconfigured',
    missingVars,
    issues,
  };
}

function extractProjectRef(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.hostname.split('.')[0] || '';
  } catch {
    return '';
  }
}

let cachedAuthClient: { key: string; client: SupabaseClient } | null = null;
let cachedServiceClient: { key: string; client: SupabaseClient } | null = null;

export function getSupabaseAuthClient(): SupabaseClient {
  const pub = getPublicSupabaseConfig();
  const url = pub.url || readSupabaseUrl();
  const key = pub.publishableKey || readSupabaseServiceRoleKey();
  if (!url || !key) {
    throw new HttpError(
      503,
      'SUPABASE_NOT_CONFIGURED',
      'Supabase server environment variables (SUPABASE_URL / VITE_SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_PUBLISHABLE_KEY) are not configured.',
    );
  }
  const cacheKey = `${url}::${key.slice(0, 12)}`;
  if (cachedAuthClient && cachedAuthClient.key === cacheKey) {
    return cachedAuthClient.client;
  }
  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedAuthClient = { key: cacheKey, client };
  return client;
}

export function getSupabaseServiceClient(): SupabaseClient | null {
  const pub = getPublicSupabaseConfig();
  const url = pub.url || readSupabaseUrl();
  const serviceKey = readSupabaseServiceRoleKey();
  if (!url || !serviceKey) return null;
  const cacheKey = `${url}::${serviceKey.slice(0, 12)}`;
  if (cachedServiceClient && cachedServiceClient.key === cacheKey) {
    return cachedServiceClient.client;
  }
  const client = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedServiceClient = { key: cacheKey, client };
  return client;
}

export function isSupabaseEnvConfigured(): boolean {
  const pub = getPublicSupabaseConfig();
  return pub.configured || Boolean(readSupabaseUrl() && readSupabaseServiceRoleKey());
}

export function isServiceRoleConfigured(): boolean {
  return Boolean(readSupabaseUrl() && readSupabaseServiceRoleKey());
}

export function getPublicMeta() {
  const pub = getPublicSupabaseConfig();
  return {
    supabaseConfigured: isSupabaseEnvConfigured(),
    supabaseProjectRef: pub.projectRef !== 'unconfigured' ? pub.projectRef : extractProjectRef(readSupabaseUrl()),
    serviceRoleConfigured: isServiceRoleConfigured(),
    aiConfigured: Boolean(process.env['GEMINI_API_KEY']?.trim()),
    aiModel: resolveGeminiModel(),
  };
}

export async function verifySupabaseAccessToken(token: string): Promise<VerifiedUser> {
  const client = getSupabaseAuthClient();
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    throw new HttpError(401, 'AUTH_INVALID_TOKEN', 'Invalid or expired authentication session.');
  }
  const user = data.user;
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const displayName =
    typeof meta['full_name'] === 'string' && meta['full_name'].trim()
      ? meta['full_name'].trim()
      : typeof meta['name'] === 'string' && meta['name'].trim()
        ? meta['name'].trim()
        : null;
  const isAnonymous = Boolean((user as { is_anonymous?: boolean }).is_anonymous);
  const authTime = user.last_sign_in_at ? Math.floor(new Date(user.last_sign_in_at).getTime() / 1000) : Math.floor(Date.now() / 1000);

  return {
    uid: user.id,
    email: user.email ?? null,
    name: displayName,
    isAnonymous,
    email_verified: Boolean(user.email_confirmed_at),
    auth_time: Number.isFinite(authTime) ? authTime : 0,
    role: 'founder',
  };
}

export function safeEqualSecret(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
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
): Promise<VerifiedUser | null> {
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

  try {
    return await verifySupabaseAccessToken(token);
  } catch (err) {
    if (err instanceof HttpError) {
      logEvent(err.statusCode >= 500 ? 'error' : 'warn', 'auth_verification_failed', {
        requestId: getRequestId(req),
        code: err.code,
      });
      sendError(req, res, err.statusCode, err.code, err.message);
      return null;
    }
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
