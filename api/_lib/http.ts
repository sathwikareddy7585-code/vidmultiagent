import type { IncomingMessage, ServerResponse } from 'http';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export interface ServerlessRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}

export interface ServerlessResponse extends ServerResponse {
  status?: (code: number) => ServerlessResponse;
  json?: (payload: unknown) => void;
}

const projectId = process.env['FIREBASE_PROJECT_ID']?.trim() || firebaseConfig.projectId;
const firestoreDatabaseId =
  process.env['VITE_FIREBASE_FIRESTORE_DATABASE_ID']?.trim() || firebaseConfig.firestoreDatabaseId;

const adminApp = getApps().length ? getApp() : initializeApp({ projectId });
const adminAuth = getAuth(adminApp);

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function getPublicMeta() {
  return {
    projectId,
    firestoreDatabaseId,
    aiConfigured: Boolean(process.env['GEMINI_API_KEY']?.trim()),
    aiModel: process.env['GEMINI_MODEL']?.trim() || 'gemini-helium',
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

export function sendJson(res: ServerlessResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

export function allowMethod(req: ServerlessRequest, res: ServerlessResponse, methods: string[]): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (!methods.includes(method)) {
    res.setHeader('Allow', methods.join(', '));
    sendJson(res, 405, { ok: false, error: `Method ${method} not allowed.` });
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
      throw new Error('Request payload exceeds maximum allowed size.');
    }
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
      throw new Error('Request payload exceeds maximum allowed size.');
    }
    return JSON.parse(req.body) as Record<string, unknown>;
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request payload exceeds maximum allowed size.'));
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
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', () => reject(new Error('Failed to read request body.')));
  });
}

export async function verifyBearerToken(
  req: ServerlessRequest,
  res: ServerlessResponse,
): Promise<DecodedIdToken | null> {
  const authHeader = req.headers['authorization'];
  const headerStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!headerStr || !headerStr.startsWith('Bearer ')) {
    sendJson(res, 401, { ok: false, error: 'Authentication required.' });
    return null;
  }
  const token = headerStr.slice('Bearer '.length).trim();
  if (!token) {
    sendJson(res, 401, { ok: false, error: 'Authentication token missing.' });
    return null;
  }
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    logEvent('warn', 'auth_token_verification_failed');
    sendJson(res, 401, { ok: false, error: 'Invalid or expired authentication session.' });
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
