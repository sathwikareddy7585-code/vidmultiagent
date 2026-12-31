import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';

export interface SupabaseConfigIssue {
  field: 'url' | 'key';
  code: 'MISSING' | 'PLACEHOLDER' | 'MALFORMED_URL' | 'SECRET_KEY_BLOCKED' | 'INVALID_KEY';
  envVar: string;
  message: string;
}

export interface SupabaseRuntimeMeta {
  url: string;
  configured: boolean;
  projectRef: string;
  source: 'vite-env' | 'runtime-api' | 'none';
  missingVars: string[];
  issues: SupabaseConfigIssue[];
}

export type StartupCheckStatus = 'ready' | 'warning' | 'error';

export interface SupabaseStartupCheck {
  key: 'env_config' | 'url_format' | 'key_format' | 'connectivity' | 'anonymous_auth' | 'migrations';
  label: string;
  status: StartupCheckStatus;
  code?: string;
  detail: string;
}

export interface SupabaseStartupReport {
  ready: boolean;
  configured: boolean;
  projectRef: string;
  source: 'vite-env' | 'runtime-api' | 'none';
  session: Session | null;
  checks: SupabaseStartupCheck[];
  primaryError: string | null;
  checkedAt: string;
}

const REQUIRED_TABLES = [
  'companies',
  'company_members',
  'departments',
  'agents',
  'projects',
  'workflow_executions',
  'workflow_steps',
] as const;

function stripQuotes(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isPlaceholder(value: string): boolean {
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
    const json = typeof atob === 'function' ? atob(padded) : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

export function extractProjectRef(url: string): string {
  if (!url) return 'unconfigured';
  try {
    return new URL(url).hostname.split('.')[0] || 'configured';
  } catch {
    return 'unconfigured';
  }
}

export function validateSupabaseConfigValues(
  rawUrlInput: string,
  rawKeyInput: string,
  source: 'vite-env' | 'runtime-api' | 'none',
): { url: string; publishableKey: string; meta: SupabaseRuntimeMeta } {
  const rawUrl = stripQuotes(rawUrlInput);
  const rawKey = stripQuotes(rawKeyInput);
  const issues: SupabaseConfigIssue[] = [];
  const missingVars: string[] = [];

  let validUrl = '';
  let validKey = '';

  if (!rawUrl) {
    missingVars.push('VITE_SUPABASE_URL');
    issues.push({
      field: 'url',
      code: 'MISSING',
      envVar: 'VITE_SUPABASE_URL',
      message: 'VITE_SUPABASE_URL is missing. Set it in your environment variables (Vercel Project Settings or .env.local).',
    });
  } else if (isPlaceholder(rawUrl)) {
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
        throw new Error('Invalid protocol');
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
            'VITE_SUPABASE_URL points to the Supabase Dashboard web page instead of the API URL (expected https://<project-ref>.supabase.co).',
        });
      } else {
        // Normalize trailing slash and strip accidental /rest/v1 or /auth/v1 suffix
        validUrl = `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      issues.push({
        field: 'url',
        code: 'MALFORMED_URL',
        envVar: 'VITE_SUPABASE_URL',
        message: 'VITE_SUPABASE_URL is malformed. Expected format: https://<project-ref>.supabase.co',
      });
    }
  }

  if (!rawKey) {
    missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY');
    issues.push({
      field: 'key',
      code: 'MISSING',
      envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
      message:
        'VITE_SUPABASE_PUBLISHABLE_KEY (or VITE_SUPABASE_ANON_KEY) is missing. Set it in your environment variables.',
    });
  } else if (isPlaceholder(rawKey)) {
    missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY');
    issues.push({
      field: 'key',
      code: 'PLACEHOLDER',
      envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
      message: 'VITE_SUPABASE_PUBLISHABLE_KEY still contains a placeholder example value.',
    });
  } else {
    const role = decodeJwtRole(rawKey);
    if (rawKey.startsWith('sb_secret_') || role === 'service_role') {
      issues.push({
        field: 'key',
        code: 'SECRET_KEY_BLOCKED',
        envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
        message:
          'Security block: a Supabase secret / service_role key was detected in browser config. Replace it with your public Publishable key (sb_publishable_...) or anon key.',
      });
    } else if (/\s/.test(rawKey) || rawKey.length < 20) {
      issues.push({
        field: 'key',
        code: 'INVALID_KEY',
        envVar: 'VITE_SUPABASE_PUBLISHABLE_KEY',
        message: 'VITE_SUPABASE_PUBLISHABLE_KEY appears truncated or contains invalid whitespace.',
      });
    } else {
      validKey = rawKey;
    }
  }

  const configured = Boolean(validUrl && validKey && issues.length === 0);
  return {
    url: configured ? validUrl : '',
    publishableKey: configured ? validKey : '',
    meta: {
      url: configured ? validUrl : '',
      configured,
      projectRef: validUrl ? extractProjectRef(validUrl) : 'unconfigured',
      source: configured ? source : rawUrl || rawKey ? source : 'none',
      missingVars,
      issues,
    },
  };
}

function readViteBuildEnv(): { url: string; key: string } {
  const rawEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : ({} as ImportMetaEnv);
  return {
    url: stripQuotes(rawEnv.VITE_SUPABASE_URL),
    key: stripQuotes(rawEnv.VITE_SUPABASE_PUBLISHABLE_KEY || rawEnv.VITE_SUPABASE_ANON_KEY),
  };
}

// Initial build-time evaluation (may be updated at runtime via /api/config/supabase)
const initialEnv = readViteBuildEnv();
const initialValidated = validateSupabaseConfigValues(
  initialEnv.url,
  initialEnv.key,
  initialEnv.url || initialEnv.key ? 'vite-env' : 'none',
);

let activeUrl = initialValidated.url;
let activeKey = initialValidated.publishableKey;
let clientInstance: SupabaseClient | null = null;

export let isSupabaseConfigured: boolean = initialValidated.meta.configured;
export const supabaseMeta: SupabaseRuntimeMeta = { ...initialValidated.meta };

function applyRuntimeConfig(url: string, key: string, meta: SupabaseRuntimeMeta): void {
  const changed = activeUrl !== url || activeKey !== key;
  activeUrl = url;
  activeKey = key;
  isSupabaseConfigured = meta.configured;
  supabaseMeta.url = meta.url;
  supabaseMeta.configured = meta.configured;
  supabaseMeta.projectRef = meta.projectRef;
  supabaseMeta.source = meta.source;
  supabaseMeta.missingVars = [...meta.missingVars];
  supabaseMeta.issues = [...meta.issues];
  if (changed) {
    clientInstance = null;
    supabase = isSupabaseConfigured ? getSupabaseClient() : null;
  }
}

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured || !activeUrl || !activeKey) {
    const reason =
      supabaseMeta.issues.map((i) => i.message).join(' ') ||
      `Missing ${supabaseMeta.missingVars.join(' and ') || 'Supabase configuration'}.`;
    throw new Error(`Supabase is not configured. ${reason}`);
  }
  if (!clientInstance) {
    clientInstance = createClient(activeUrl, activeKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'autocompany.supabase.auth',
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  }
  return clientInstance;
}

export let supabase: SupabaseClient | null = isSupabaseConfigured ? getSupabaseClient() : null;

interface RuntimeApiConfigPayload {
  ok?: boolean;
  configured?: boolean;
  url?: string;
  publishableKey?: string;
  projectRef?: string;
  missingVars?: string[];
  issues?: SupabaseConfigIssue[];
  error?: string;
}

async function fetchRuntimePublicConfig(): Promise<RuntimeApiConfigPayload | null> {
  if (typeof fetch === 'undefined') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
  try {
    const res = await fetch('/api/config/supabase', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller?.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return null;
    }
    return (await res.json()) as RuntimeApiConfigPayload;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Resolves public Supabase configuration from Vite build-time env first, then falls back
 * to the secure public runtime endpoint (/api/config/supabase).
 */
export async function resolveSupabaseRuntimeConfig(forceRefresh = false): Promise<SupabaseRuntimeMeta> {
  const buildEnv = readViteBuildEnv();
  const buildResult = validateSupabaseConfigValues(
    buildEnv.url,
    buildEnv.key,
    buildEnv.url || buildEnv.key ? 'vite-env' : 'none',
  );

  // If build-time config is valid and we aren't forcing a refresh, use it immediately.
  if (buildResult.meta.configured && !forceRefresh) {
    applyRuntimeConfig(buildResult.url, buildResult.publishableKey, buildResult.meta);
    return { ...supabaseMeta };
  }

  // Try secure runtime config endpoint (works in AI Studio preview and Vercel serverless)
  const runtimePayload = await fetchRuntimePublicConfig();
  if (runtimePayload) {
    if (runtimePayload.configured && runtimePayload.url && runtimePayload.publishableKey) {
      const rtResult = validateSupabaseConfigValues(
        runtimePayload.url,
        runtimePayload.publishableKey,
        'runtime-api',
      );
      if (rtResult.meta.configured) {
        applyRuntimeConfig(rtResult.url, rtResult.publishableKey, rtResult.meta);
        return { ...supabaseMeta };
      }
      applyRuntimeConfig('', '', rtResult.meta);
      return { ...supabaseMeta };
    }

    // If runtime returned explicit validation issues (e.g. malformed URL or secret key blocked),
    // surface those accurately rather than hiding them behind "missing env vars".
    if (Array.isArray(runtimePayload.issues) && runtimePayload.issues.length > 0 && !buildResult.meta.configured) {
      const mergedIssues = buildResult.meta.issues.some((i) => i.code !== 'MISSING')
        ? buildResult.meta.issues
        : runtimePayload.issues;
      applyRuntimeConfig('', '', {
        url: '',
        configured: false,
        projectRef: 'unconfigured',
        source: buildResult.meta.issues.some((i) => i.code !== 'MISSING') ? 'vite-env' : 'runtime-api',
        missingVars: runtimePayload.missingVars ?? buildResult.meta.missingVars,
        issues: mergedIssues,
      });
      return { ...supabaseMeta };
    }
  }

  applyRuntimeConfig(buildResult.url, buildResult.publishableKey, buildResult.meta);
  return { ...supabaseMeta };
}

let pendingAnonPromise: Promise<Session> | null = null;

/**
 * Automatically establishes or restores a persistent Supabase anonymous session.
 * Existing sessions (anonymous guest or linked permanent account) are always preserved.
 */
export async function ensureAnonymousSession(): Promise<Session> {
  const client = getSupabaseClient();
  const { data: existing, error: sessionErr } = await client.auth.getSession();
  if (sessionErr) {
    console.warn('[supabase] Failed reading existing session:', sessionErr.message);
  }
  if (existing.session) {
    return existing.session;
  }

  if (!pendingAnonPromise) {
    pendingAnonPromise = (async () => {
      const { data, error } = await client.auth.signInAnonymously();
      if (error || !data.session) {
        const msg = error?.message || 'Unable to create anonymous guest session.';
        const lower = msg.toLowerCase();
        if (lower.includes('anonymous') && lower.includes('disabled')) {
          throw new Error(
            'Anonymous sign-ins are disabled in your Supabase project. Enable them in Supabase Dashboard → Authentication → Providers → Anonymous.',
          );
        }
        if (lower.includes('invalid api key') || lower.includes('invalid jwt') || lower.includes('apikey')) {
          throw new Error(
            'Supabase rejected the publishable API key. Confirm VITE_SUPABASE_PUBLISHABLE_KEY matches Project Settings → API Keys.',
          );
        }
        throw new Error(msg);
      }
      return data.session;
    })().finally(() => {
      pendingAnonPromise = null;
    });
  }

  return pendingAnonPromise;
}

export async function getCurrentUser(): Promise<User | null> {
  if (!isSupabaseConfigured) return null;
  const client = getSupabaseClient();
  const { data } = await client.auth.getUser();
  return data.user ?? null;
}

export async function getAuthToken(): Promise<string> {
  const session = await ensureAnonymousSession();
  if (!session.access_token) {
    throw new Error('Supabase session token is missing.');
  }
  return session.access_token;
}

/**
 * Optional: upgrades the current anonymous guest session to a permanent email/password
 * account while preserving the exact same user UUID and all owned companies.
 */
export async function linkEmailAccount(
  email: string,
  password: string,
  displayName?: string,
): Promise<{ user: User; message: string }> {
  const cleanedEmail = email.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim().toLowerCase();
  if (!cleanedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanedEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  if (!password || password.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }
  const client = getSupabaseClient();
  await ensureAnonymousSession();
  const { data, error } = await client.auth.updateUser({
    email: cleanedEmail,
    password,
    data: displayName?.trim() ? { display_name: displayName.trim().slice(0, 120) } : undefined,
  });
  if (error || !data.user) {
    throw new Error(error?.message || 'Unable to link email account.');
  }
  return {
    user: data.user,
    message: `Verification link sent to ${cleanedEmail}. Your existing companies remain linked to your account.`,
  };
}

/**
 * Optional: links a Google identity to the current guest session.
 */
export async function linkGoogleAccount(): Promise<void> {
  const client = getSupabaseClient();
  await ensureAnonymousSession();
  const { error } = await client.auth.linkIdentity({
    provider: 'google',
    options: {
      redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
    },
  });
  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Optional: signs into an already-linked permanent email/password account.
 */
export async function signInWithExistingAccount(email: string, password: string): Promise<Session> {
  const cleanedEmail = email.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim().toLowerCase();
  if (!cleanedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanedEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  const client = getSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({ email: cleanedEmail, password });
  if (error || !data.session) {
    throw new Error(error?.message || 'Invalid email or password.');
  }
  return data.session;
}

/**
 * Signs out the current session and clears local auth cache.
 */
export async function signOutSession(): Promise<void> {
  if (!isSupabaseConfigured) return;
  const client = getSupabaseClient();
  await client.auth.signOut();
}

export interface ConnectionTestResult {
  reachable: boolean;
  checkedAt: string;
  projectRef: string;
  authSettingsReachable?: boolean;
  anonymousEnabled?: boolean | null;
  migrationsReady?: boolean;
  missingTables?: string[];
  errorCode?: string;
  error?: string;
}

function isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = (error.code || '').toUpperCase();
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

/**
 * Probes Supabase Auth settings directly to distinguish connectivity errors,
 * rejected API keys, and disabled Anonymous Sign-Ins without touching private data.
 */
async function probeSupabaseAuthSettings(): Promise<{
  ok: boolean;
  anonymousEnabled: boolean | null;
  code?: string;
  error?: string;
}> {
  if (!activeUrl || !activeKey) {
    return { ok: false, anonymousEnabled: null, code: 'CONFIG_MISSING', error: 'Supabase URL or publishable key missing.' };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
  try {
    const res = await fetch(`${activeUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: activeKey,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        anonymousEnabled: null,
        code: 'INVALID_KEY',
        error: `Supabase rejected the publishable API key (HTTP ${res.status}). Confirm VITE_SUPABASE_PUBLISHABLE_KEY matches your project's Publishable / anon key.`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        anonymousEnabled: null,
        code: `HTTP_${res.status}`,
        error: `Supabase Auth returned HTTP ${res.status}. Verify your project URL and that the project is active (not paused).`,
      };
    }
    const body = (await res.json().catch(() => null)) as {
      external?: { anonymous_users?: boolean };
      disable_signup?: boolean;
    } | null;
    const anonEnabled =
      typeof body?.external?.anonymous_users === 'boolean' ? body.external.anonymous_users : null;
    if (body?.disable_signup === true) {
      return {
        ok: true,
        anonymousEnabled: false,
        code: 'SIGNUPS_DISABLED',
        error: 'User sign-ups are disabled in Supabase Auth settings. Enable "Allow new users to sign up" and Anonymous Sign-Ins.',
      };
    }
    return { ok: true, anonymousEnabled: anonEnabled };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      anonymousEnabled: null,
      code: isAbort ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR',
      error: isAbort
        ? `Connection to Supabase (${supabaseMeta.projectRef}) timed out after 8 seconds. Check network access or project status.`
        : `Unable to reach Supabase (${supabaseMeta.projectRef}): ${raw}. Check the project URL, DNS, CORS, or whether the project is paused.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function verifyRequiredMigrations(): Promise<{
  ready: boolean;
  missingTables: string[];
  error?: string;
}> {
  if (!isSupabaseConfigured) {
    return { ready: false, missingTables: [...REQUIRED_TABLES], error: 'Supabase is not configured.' };
  }
  try {
    const client = getSupabaseClient();
    const missingTables: string[] = [];
    for (const table of REQUIRED_TABLES) {
      const { error } = await client.from(table).select('id', { count: 'exact', head: true });
      if (isMissingTableError(error)) {
        missingTables.push(table);
      } else if (error) {
        const lower = (error.message || '').toLowerCase();
        // Permission denied / RLS errors before session are expected and prove the table exists
        if (!lower.includes('permission') && !lower.includes('jwt') && !lower.includes('rls')) {
          return { ready: false, missingTables, error: `${table}: ${error.message}` };
        }
      }
    }
    if (missingTables.length > 0) {
      return {
        ready: false,
        missingTables,
        error: `Database migrations incomplete. Missing table(s): ${missingTables.join(', ')}. Run supabase/migrations/0001_initial_schema.sql and 0002_realtime_and_worker.sql in the Supabase SQL Editor.`,
      };
    }
    return { ready: true, missingTables: [] };
  } catch (err) {
    return {
      ready: false,
      missingTables: [],
      error: err instanceof Error ? err.message : 'Unable to verify database migrations.',
    };
  }
}

export async function testSupabaseConnection(): Promise<ConnectionTestResult> {
  const checkedAt = new Date().toISOString();
  await resolveSupabaseRuntimeConfig(false);
  if (!isSupabaseConfigured) {
    return {
      reachable: false,
      checkedAt,
      projectRef: supabaseMeta.projectRef,
      errorCode: supabaseMeta.issues[0]?.code ?? 'CONFIG_MISSING',
      error:
        supabaseMeta.issues.map((i) => i.message).join(' ') ||
        `Missing environment variables: ${supabaseMeta.missingVars.join(', ')}`,
    };
  }

  const authProbe = await probeSupabaseAuthSettings();
  if (!authProbe.ok) {
    return {
      reachable: false,
      checkedAt,
      projectRef: supabaseMeta.projectRef,
      authSettingsReachable: false,
      anonymousEnabled: authProbe.anonymousEnabled,
      errorCode: authProbe.code,
      error: authProbe.error,
    };
  }

  const migrationCheck = await verifyRequiredMigrations();
  return {
    reachable: true,
    checkedAt,
    projectRef: supabaseMeta.projectRef,
    authSettingsReachable: true,
    anonymousEnabled: authProbe.anonymousEnabled,
    migrationsReady: migrationCheck.ready,
    missingTables: migrationCheck.missingTables,
    errorCode: migrationCheck.ready ? undefined : 'MIGRATIONS_PENDING',
    error: migrationCheck.error,
  };
}

/**
 * Full startup & Retry Connection verifier:
 * 1. Loads public config (Vite build-time env, falling back to /api/config/supabase)
 * 2. Validates URL format and publishable key format separately (blocks secret/service_role keys)
 * 3. Probes Supabase Auth settings for live connectivity, key validity & Anonymous Sign-In status
 * 4. Establishes or restores the persistent anonymous guest session
 * 5. Confirms required PostgreSQL migrations exist
 */
export async function initializeSupabaseRuntime(options?: {
  forceRefresh?: boolean;
}): Promise<SupabaseStartupReport> {
  const checkedAt = new Date().toISOString();
  const checks: SupabaseStartupCheck[] = [];

  const meta = await resolveSupabaseRuntimeConfig(Boolean(options?.forceRefresh));

  const urlIssue = meta.issues.find((i) => i.field === 'url');
  const keyIssue = meta.issues.find((i) => i.field === 'key');

  checks.push({
    key: 'env_config',
    label: 'Environment configuration',
    status: meta.configured ? 'ready' : 'error',
    code: meta.configured ? undefined : meta.issues[0]?.code ?? 'CONFIG_MISSING',
    detail: meta.configured
      ? `Loaded public config from ${meta.source === 'runtime-api' ? 'server runtime endpoint' : 'Vite build env'} (project: ${meta.projectRef}).`
      : `Missing or invalid: ${meta.missingVars.length > 0 ? meta.missingVars.join(', ') : meta.issues.map((i) => i.envVar).join(', ')}.`,
  });

  checks.push({
    key: 'url_format',
    label: 'Project URL validation',
    status: urlIssue ? 'error' : 'ready',
    code: urlIssue?.code,
    detail: urlIssue ? urlIssue.message : `Valid Supabase API URL (${meta.projectRef}).`,
  });

  checks.push({
    key: 'key_format',
    label: 'Publishable key validation',
    status: keyIssue ? 'error' : 'ready',
    code: keyIssue?.code,
    detail: keyIssue ? keyIssue.message : 'Public publishable/anon key format verified (no secret keys exposed).',
  });

  if (!meta.configured) {
    return {
      ready: false,
      configured: false,
      projectRef: meta.projectRef,
      source: meta.source,
      session: null,
      checks,
      primaryError: meta.issues[0]?.message || 'Supabase environment variables are missing.',
      checkedAt,
    };
  }

  // Step 3: Live connectivity, API key rejection, and Anonymous Sign-In status check
  const authProbe = await probeSupabaseAuthSettings();
  if (!authProbe.ok) {
    checks.push({
      key: 'connectivity',
      label: 'Supabase connectivity',
      status: 'error',
      code: authProbe.code,
      detail: authProbe.error || 'Unable to connect to Supabase.',
    });
    return {
      ready: false,
      configured: true,
      projectRef: meta.projectRef,
      source: meta.source,
      session: null,
      checks,
      primaryError: authProbe.error || 'Unable to connect to Supabase.',
      checkedAt,
    };
  }

  checks.push({
    key: 'connectivity',
    label: 'Supabase connectivity',
    status: 'ready',
    detail: `Connected to Supabase Auth & API (${meta.projectRef}).`,
  });

  // Step 4: Anonymous Sign-In check + persistent guest session
  if (authProbe.anonymousEnabled === false) {
    const anonMsg =
      authProbe.error ||
      'Anonymous sign-ins are disabled in your Supabase project. Enable them in Supabase Dashboard → Authentication → Providers → Anonymous.';
    checks.push({
      key: 'anonymous_auth',
      label: 'Anonymous guest sign-in',
      status: 'error',
      code: 'ANONYMOUS_DISABLED',
      detail: anonMsg,
    });
    return {
      ready: false,
      configured: true,
      projectRef: meta.projectRef,
      source: meta.source,
      session: null,
      checks,
      primaryError: anonMsg,
      checkedAt,
    };
  }

  let session: Session | null = null;
  try {
    session = await ensureAnonymousSession();
    checks.push({
      key: 'anonymous_auth',
      label: 'Anonymous guest sign-in',
      status: 'ready',
      detail: session.user.is_anonymous
        ? 'Persistent anonymous guest session active.'
        : `Authenticated account restored (${session.user.email || session.user.id.slice(0, 8)}).`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to establish anonymous guest session.';
    checks.push({
      key: 'anonymous_auth',
      label: 'Anonymous guest sign-in',
      status: 'error',
      code: 'ANON_SESSION_FAILED',
      detail: msg,
    });
    return {
      ready: false,
      configured: true,
      projectRef: meta.projectRef,
      source: meta.source,
      session: null,
      checks,
      primaryError: msg,
      checkedAt,
    };
  }

  // Step 5: Verify required SQL migrations exist
  const migrationCheck = await verifyRequiredMigrations();
  if (!migrationCheck.ready) {
    checks.push({
      key: 'migrations',
      label: 'Database schema migrations',
      status: 'error',
      code: 'MIGRATIONS_PENDING',
      detail:
        migrationCheck.error ||
        'Required SQL tables are missing. Run supabase/migrations/0001_initial_schema.sql and 0002_realtime_and_worker.sql.',
    });
    return {
      ready: false,
      configured: true,
      projectRef: meta.projectRef,
      source: meta.source,
      session,
      checks,
      primaryError: migrationCheck.error || 'Database migrations have not been executed.',
      checkedAt,
    };
  }

  checks.push({
    key: 'migrations',
    label: 'Database schema migrations',
    status: 'ready',
    detail: `All ${REQUIRED_TABLES.length} core tables verified.`,
  });

  return {
    ready: true,
    configured: true,
    projectRef: meta.projectRef,
    source: meta.source,
    session,
    checks,
    primaryError: null,
    checkedAt,
  };
}

export function formatSupabaseError(error: unknown, context: string): never {
  const message =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(`[supabase:${context}]`, message);
  throw new Error(`${context}: ${message}`);
}
