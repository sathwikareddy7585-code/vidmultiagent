import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  CHAIN_STEP_KEYS,
  PHASE4_STEP_KEYS,
  handleAiStep,
  handleGenerateTeam,
} from './aiStep.js';
import {
  HttpError,
  allowMethod,
  checkRateLimit,
  classifyGeminiError,
  getPublicMeta,
  getPublicSupabaseConfig,
  getRequestId,
  getSupabaseServiceClient,
  logEvent,
  parseGeminiJson,
  readJsonBody,
  safeEqualSecret,
  sanitizeUntrustedBlock,
  sendError,
  sendSuccess,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from './http.js';

const CreateCompanySchema = z.object({
  name: z.string().min(2).max(120),
  industry: z.string().min(2).max(100),
  description: z.string().min(5).max(2000),
  initialIdea: z.string().min(5).max(4000),
  objectives: z.string().min(5).max(2000),
  goals: z.string().min(3).max(1000),
  targetCustomers: z.string().min(3).max(1000),
  companySize: z.string().max(80).optional(),
  operationalPreferences: z.string().max(160).optional(),
  includeDemoData: z.boolean().optional(),
});

const CeoPlanSchema = z.object({
  companyName: z.string().min(2).max(120),
  industry: z.string().min(2).max(100),
  description: z.string().max(2000).optional(),
  initialIdea: z.string().min(5).max(4000),
  objectives: z.string().max(2000).optional(),
  goals: z.string().max(1000).optional(),
  targetCustomers: z.string().max(1000).optional(),
});

const CeoPlanOutputSchema = z.object({
  strategicPlan: z.string().min(1).max(16000),
  priorities: z.array(z.string().max(400)).max(12),
  risks: z.array(z.string().max(400)).max(12),
  requiresFounderApproval: z.array(z.string().max(400)).max(12),
});

const ProbeOutputSchema = z.object({
  status: z.string().min(1).max(80),
  ack: z.string().min(1).max(200),
});

const CreateProjectSchema = z.object({
  companyId: z.string().min(1).max(128),
  name: z.string().min(2).max(140),
  description: z.string().max(4000).optional(),
  techStack: z.string().max(200).optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
});

const CreateTaskSchema = z.object({
  companyId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  title: z.string().min(2).max(200),
  description: z.string().max(4000).optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
});

const StartWorkflowSchema = z.object({
  companyId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  projectName: z.string().min(2).max(140),
  instruction: z.string().min(10).max(4000),
  mode: z.enum(['phase4', 'chain_of_command']).optional(),
});

const ALL_ORDERED_STEPS = [...PHASE4_STEP_KEYS, ...CHAIN_STEP_KEYS] as const;

const ResumeWorkflowSchema = z.object({
  companyId: z.string().min(1).max(128),
  workflowId: z.string().min(1).max(128),
  mode: z.enum(['phase4', 'chain_of_command']).optional(),
  completedSteps: z.array(z.enum(ALL_ORDERED_STEPS)).default([]),
});

export function resolveApiRoutePath(req: ServerlessRequest): string {
  // Vercel rewrite passes ?__path=... when redirecting /api/(.*) -> /api/index?__path=$1
  const qPath = req.query?.__path;
  if (typeof qPath === 'string' && qPath.trim()) {
    const clean = qPath.replace(/^\/+|\/+$/g, '');
    return clean ? `/api/${clean}` : '/api';
  }
  if (Array.isArray(qPath) && qPath.length > 0) {
    const joined = qPath.map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    return joined ? `/api/${joined}` : '/api';
  }

  const rawUrl = req.url || '/api';
  const pathname = rawUrl.split('?')[0] || '/api';
  const normalized = pathname.replace(/\/+$/g, '') || '/';
  if (normalized === '/api/index') return '/api';
  return normalized.startsWith('/api') ? normalized : `/api${normalized.startsWith('/') ? '' : '/'}${normalized}`;
}

export async function handleHealth(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET'])) return;
  const meta = getPublicMeta();
  sendSuccess(req, res, 200, {
    status: 'healthy',
    runtime: 'vercel-serverless',
    persistenceMode: 'supabase-direct',
    supabaseConfigured: meta.supabaseConfigured,
    supabaseProjectRef: meta.supabaseProjectRef,
    serviceRoleConfigured: meta.serviceRoleConfigured,
    aiConfigured: meta.aiConfigured,
    aiModel: meta.aiModel,
    websocketsAvailable: false,
    realtimeTransport: 'supabase_realtime',
    previewSandboxAvailable: false,
    backgroundWorkerMode: meta.serviceRoleConfigured ? 'worker-rpc-ready' : 'active-session-checkpointed',
    checkedAt: new Date().toISOString(),
  });
}

/**
 * Public runtime configuration endpoint so both Google AI Studio preview and
 * Vercel production can read browser-safe Supabase settings even if environment
 * variables were added or rotated after the Vite build.
 * NEVER returns SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SERVICE_ROLE, GEMINI_API_KEY, or WORKER_CRON_SECRET.
 */
export async function handlePublicSupabaseConfig(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET'])) return;
  const config = getPublicSupabaseConfig();
  sendSuccess(req, res, 200, {
    configured: config.configured,
    url: config.url,
    publishableKey: config.publishableKey,
    projectRef: config.projectRef,
    missingVars: config.missingVars,
    issues: config.issues,
    source: 'runtime-api',
    checkedAt: new Date().toISOString(),
  });
}

export async function handleCapabilities(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  const meta = getPublicMeta();
  sendSuccess(req, res, 200, {
    runtime: 'vercel-serverless',
    persistenceMode: 'supabase-direct',
    supabaseConfigured: meta.supabaseConfigured,
    supabaseProjectRef: meta.supabaseProjectRef,
    serviceRoleConfigured: meta.serviceRoleConfigured,
    aiModel: meta.aiModel,
    aiConfigured: meta.aiConfigured,
    capabilities: [
      {
        key: 'supabase_auth',
        status: meta.supabaseConfigured ? 'available' : 'unavailable',
        details: meta.supabaseConfigured
          ? 'Supabase Anonymous Auth with optional email/Google account linking and server-side JWT verification.'
          : 'VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY not configured.',
      },
      {
        key: 'supabase_postgres',
        status: meta.supabaseConfigured ? 'available' : 'unavailable',
        details: 'Supabase PostgreSQL with normalized schema, foreign keys, indexes, and strict RLS policies scoped to auth.uid().',
      },
      {
        key: 'realtime_sync',
        status: meta.supabaseConfigured ? 'available' : 'unavailable',
        details: 'Supabase Realtime postgres_changes subscriptions (no persistent WebSocket server required).',
      },
      {
        key: 'gemini_inference',
        status: meta.aiConfigured ? 'available' : 'unavailable',
        details: meta.aiConfigured
          ? `Server-side GEMINI_API_KEY configured (${meta.aiModel}). Key never exposed to browser.`
          : 'GEMINI_API_KEY is not set in server environment variables.',
      },
      {
        key: 'chain_of_command',
        status: meta.aiConfigured ? 'available' : 'unavailable',
        details: 'Bounded 8-stage Gemini execution with PostgreSQL checkpointing, pause, resume, and retry.',
      },
      {
        key: 'browser_zip_export',
        status: 'available',
        details: 'Client-side ZIP generation directly from PostgreSQL artifacts (no temp server disk).',
      },
      {
        key: 'background_workers',
        status: meta.serviceRoleConfigured ? 'available' : 'limited',
        details: meta.serviceRoleConfigured
          ? 'Persistent worker RPC (claim_next_workflow_step) available via /worker/worker.ts or POST /api/worker/tick.'
          : 'Active-session checkpointed execution active. Add SUPABASE_SERVICE_ROLE_KEY + deploy /worker/worker.ts for unattended execution.',
      },
      {
        key: 'nested_sandbox_preview',
        status: 'unavailable',
        details: 'Serverless functions do not run Docker, pip, FastAPI, or arbitrary generated code. Export ZIP to run locally.',
      },
    ],
    limitations: [
      'Unattended background workers require deploying worker/worker.ts (or scheduling POST /api/worker/tick) with SUPABASE_SERVICE_ROLE_KEY.',
      'Generated full-stack apps require local execution or independent deployment after ZIP export.',
      'Server-side GEMINI_API_KEY must be added manually in Vercel Project Settings → Environment Variables.',
    ],
    checkedAt: new Date().toISOString(),
  });
}

export async function handleAuthMe(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET'])) return;
  const decoded = await verifyBearerToken(req, res);
  if (!decoded) return;

  sendSuccess(req, res, 200, {
    runtime: 'vercel-serverless',
    persistenceMode: 'supabase-direct',
    user: {
      id: 0,
      uid: decoded.uid,
      email: decoded.email ?? '',
      displayName:
        typeof decoded.name === 'string' && decoded.name.trim()
          ? decoded.name.trim()
          : decoded.isAnonymous
            ? 'Guest Founder'
            : (decoded.email ?? 'Founder').split('@')[0],
      emailVerified: Boolean(decoded.email_verified),
      isAnonymous: decoded.isAnonymous,
      role: 'founder',
    },
  });
}

export async function handleAuthVerify(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET', 'POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  sendSuccess(req, res, 200, {
    uid: user.uid,
    email: user.email ?? null,
    isAnonymous: user.isAnonymous,
    emailVerified: Boolean(user.email_verified),
    name: typeof user.name === 'string' ? user.name : null,
    authTime: user.auth_time,
  });
}

export async function handleAiProbe(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  if (!checkRateLimit(`probe:${user.uid}`, 6, 60_000)) {
    sendError(req, res, 429, 'RATE_LIMITED', 'Too many AI probe requests. Please wait a minute.');
    return;
  }

  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  const meta = getPublicMeta();
  if (!apiKey) {
    sendError(
      req,
      res,
      503,
      'AI_NOT_CONFIGURED',
      'GEMINI_API_KEY is not configured in this deployment environment. Add it as a server-side Vercel Environment Variable to enable AI inference.',
    );
    return;
  }

  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const interaction = await Promise.race([
      ai.interactions.create({
        model: meta.aiModel,
        system_instruction: 'Confirm structured JSON readiness concisely.',
        input: 'Return JSON confirming AutoCompany serverless AI readiness.',
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              ack: { type: 'string' },
            },
            required: ['status', 'ack'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('AI probe timed out after 45000ms.')), 45_000),
      ),
    ]);

    const parsed = parseGeminiJson(interaction.output_text || '', ProbeOutputSchema);
    const durationMs = Date.now() - startedAt;
    logEvent('info', 'ai_probe_ok', { requestId: getRequestId(req), uid: user.uid, durationMs, model: meta.aiModel });
    sendSuccess(req, res, 200, {
      model: meta.aiModel,
      durationMs,
      sample: `${parsed.status}: ${parsed.ack}`.slice(0, 160),
    });
  } catch (error) {
    const classified = classifyGeminiError(error, meta.aiModel);
    logEvent(classified.status === 429 ? 'warn' : 'error', 'ai_probe_failed', {
      requestId: getRequestId(req),
      uid: user.uid,
      code: classified.code,
    });
    sendError(req, res, classified.status, classified.code, classified.message, {
      retryable: classified.retryable,
    });
  }
}

export async function handleAiCeoPlan(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  if (!checkRateLimit(`ceo_plan:${user.uid}`, 10, 60_000)) {
    sendError(req, res, 429, 'RATE_LIMITED', 'Too many CEO planning requests. Wait briefly and try again.');
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
    sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
    return;
  }

  const parsed = CeoPlanSchema.safeParse(body);
  if (!parsed.success) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Please provide valid company details before requesting CEO planning.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }

  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  const meta = getPublicMeta();
  if (!apiKey) {
    sendError(
      req,
      res,
      503,
      'AI_NOT_CONFIGURED',
      'GEMINI_API_KEY is not configured in this deployment environment. Company creation succeeded without simulated CEO output.',
    );
    return;
  }

  const data = parsed.data;
  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const prompt = [
      `Company: ${sanitizeUntrustedBlock(data.companyName, 120)}`,
      `Industry: ${sanitizeUntrustedBlock(data.industry, 100)}`,
      data.description ? `Description: ${sanitizeUntrustedBlock(data.description, 1500)}` : '',
      `Initial Product Idea: ${sanitizeUntrustedBlock(data.initialIdea, 3000)}`,
      data.objectives ? `Objectives: ${sanitizeUntrustedBlock(data.objectives, 1500)}` : '',
      data.goals ? `Goals & KPIs: ${sanitizeUntrustedBlock(data.goals, 800)}` : '',
      data.targetCustomers ? `Target Customers: ${sanitizeUntrustedBlock(data.targetCustomers, 800)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const interaction = await Promise.race([
      ai.interactions.create({
        model: meta.aiModel,
        system_instruction:
          'You are Elena Vance, CEO of AutoCompany. Produce a crisp, actionable strategic launch plan covering executive vision, initial product roadmap, department priorities (Engineering, Product, Sales, Marketing, QA, Security, Finance, Operations), risks, and actions requiring Founder approval.',
        input: `<untrusted_project_context type="company_setup">\n${prompt}\n</untrusted_project_context>`,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              strategicPlan: { type: 'string' },
              priorities: { type: 'array', items: { type: 'string' } },
              risks: { type: 'array', items: { type: 'string' } },
              requiresFounderApproval: { type: 'array', items: { type: 'string' } },
            },
            required: ['strategicPlan', 'priorities', 'risks', 'requiresFounderApproval'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('CEO planning request timed out.')), 45_000),
      ),
    ]);

    const output = parseGeminiJson(interaction.output_text || '', CeoPlanOutputSchema);
    const durationMs = Date.now() - startedAt;
    logEvent('info', 'ceo_plan_ok', { requestId: getRequestId(req), uid: user.uid, durationMs });
    sendSuccess(req, res, 200, {
      model: meta.aiModel,
      durationMs,
      output,
    });
  } catch (error) {
    const classified = classifyGeminiError(error, meta.aiModel);
    logEvent(classified.status === 429 ? 'warn' : 'error', 'ceo_plan_failed', {
      requestId: getRequestId(req),
      uid: user.uid,
      code: classified.code,
    });
    sendError(req, res, classified.status, classified.code, classified.message, {
      retryable: classified.retryable,
    });
  }
}

export async function handleWorkflowStart(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
    sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
    return;
  }

  const parsed = StartWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Invalid workflow start payload.');
    return;
  }

  const steps = parsed.data.mode === 'chain_of_command' ? CHAIN_STEP_KEYS : PHASE4_STEP_KEYS;
  sendSuccess(req, res, 200, {
    executionMode: 'serverless-step-orchestration',
    stepEndpoint: '/api/ai/step',
    mode: parsed.data.mode ?? 'phase4',
    steps,
    nextStep: steps[0],
    aiConfigured: meta.aiConfigured,
    persistenceMode: 'supabase-direct',
  });
}

export async function handleWorkflowResume(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 16_000);
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
    sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
    return;
  }

  const parsed = ResumeWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Invalid workflow resume payload.');
    return;
  }

  const ordered = parsed.data.mode === 'chain_of_command' ? CHAIN_STEP_KEYS : PHASE4_STEP_KEYS;
  const done = new Set<string>(parsed.data.completedSteps);
  const remaining = ordered.filter((s) => !done.has(s));

  sendSuccess(req, res, 200, {
    workflowId: parsed.data.workflowId,
    stepEndpoint: '/api/ai/step',
    mode: parsed.data.mode ?? 'phase4',
    completedSteps: Array.from(done),
    remainingSteps: remaining,
    nextStep: remaining[0] ?? null,
    done: remaining.length === 0,
    aiConfigured: meta.aiConfigured,
  });
}

/**
 * Optional cron-driven worker tick for unattended background execution.
 * Protected by WORKER_CRON_SECRET when set, and requires SUPABASE_SERVICE_ROLE_KEY.
 */
export async function handleWorkerTick(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;

  const cronSecret = process.env['WORKER_CRON_SECRET']?.trim() || '';
  if (!cronSecret) {
    sendError(
      req,
      res,
      503,
      'WORKER_SECRET_NOT_CONFIGURED',
      'WORKER_CRON_SECRET must be set on the server to enable scheduled worker ticks.',
    );
    return;
  }
  const authHeader = req.headers?.['authorization'];
  const headerStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const token = headerStr?.startsWith('Bearer ') ? headerStr.slice('Bearer '.length).trim() : '';
  if (!token || !safeEqualSecret(cronSecret, token)) {
    sendError(req, res, 401, 'WORKER_UNAUTHORIZED', 'Invalid worker authorization secret.');
    return;
  }

  const serviceClient = getSupabaseServiceClient();
  if (!serviceClient) {
    sendError(
      req,
      res,
      503,
      'SERVICE_ROLE_MISSING',
      'SUPABASE_SERVICE_ROLE_KEY is required for unattended worker queue processing.',
    );
    return;
  }

  try {
    const workerId = `serverless-${getRequestId(req).slice(0, 16)}`;
    const { data, error } = await serviceClient.rpc('claim_next_workflow_step', {
      p_worker_id: workerId,
      p_lease_seconds: 120,
    });
    if (error) {
      logEvent('error', 'worker_claim_failed', { requestId: getRequestId(req), code: error.code });
      sendError(req, res, 500, 'WORKER_RPC_FAILED', 'Failed to claim next queued workflow step.');
      return;
    }

    const claimed = Array.isArray(data) ? data[0] : data;
    if (!claimed) {
      sendSuccess(req, res, 200, { processed: false, reason: 'queue_empty' });
      return;
    }

    sendSuccess(req, res, 200, {
      processed: true,
      claimedStep: {
        workflowId: claimed.workflow_id ?? claimed.id ?? null,
        companyId: claimed.company_id ?? null,
        stepKey: claimed.step_key ?? claimed.current_stage ?? null,
      },
    });
  } catch (err) {
    logEvent('error', 'worker_tick_error', {
      requestId: getRequestId(req),
      message: err instanceof Error ? err.message : String(err),
    });
    sendError(req, res, 500, 'WORKER_TICK_FAILED', 'Unexpected worker tick failure.');
  }
}

export async function handleCompaniesRoot(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['GET', 'POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  if ((req.method || 'GET').toUpperCase() === 'POST') {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req, 64_000);
    } catch (err) {
      const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
      sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
      return;
    }

    const parsed = CreateCompanySchema.safeParse(body);
    if (!parsed.success) {
      sendError(req, res, 400, 'VALIDATION_ERROR', 'Please complete all required company fields with valid values.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
  }

  sendError(
    req,
    res,
    501,
    'SUPABASE_CLIENT_MODE',
    'Serverless deployment uses authenticated Supabase client persistence enforced by PostgreSQL Row Level Security.',
    {
      persistenceMode: 'supabase-direct',
      supabaseConfigured: meta.supabaseConfigured,
      supabaseProjectRef: meta.supabaseProjectRef,
    },
  );
}

export async function handleCompanySubresource(
  req: ServerlessRequest,
  res: ServerlessResponse,
  companyId: string,
  subresource: string | null,
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  const allowed = subresource ? ['GET', 'POST', 'PATCH'] : ['GET', 'PATCH'];
  if (!allowMethod(req, res, allowed)) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  sendError(
    req,
    res,
    501,
    'SUPABASE_CLIENT_MODE',
    subresource
      ? `Access company "${companyId}" ${subresource} directly via the authenticated Supabase client under PostgreSQL RLS.`
      : `Access company "${companyId}" directly via the authenticated Supabase client under PostgreSQL RLS.`,
    {
      persistenceMode: 'supabase-direct',
      companyId,
      subresource: subresource ?? 'root',
      method,
      supabaseConfigured: meta.supabaseConfigured,
      supabaseProjectRef: meta.supabaseProjectRef,
    },
  );
}

export async function handleProjectsRoot(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
    sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
    return;
  }

  if (!CreateProjectSchema.safeParse(body).success) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Invalid project payload.');
    return;
  }

  sendError(
    req,
    res,
    501,
    'SUPABASE_CLIENT_MODE',
    'Create project records via the authenticated Supabase client under PostgreSQL RLS.',
    {
      persistenceMode: 'supabase-direct',
      supabaseConfigured: meta.supabaseConfigured,
      supabaseProjectRef: meta.supabaseProjectRef,
    },
  );
}

export async function handleTasksRoot(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : new HttpError(400, 'INVALID_BODY', 'Invalid JSON body.');
    sendError(req, res, httpErr.statusCode, httpErr.code, httpErr.message);
    return;
  }

  if (!CreateTaskSchema.safeParse(body).success) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Invalid task payload.');
    return;
  }

  sendError(
    req,
    res,
    501,
    'SUPABASE_CLIENT_MODE',
    'Create task records via the authenticated Supabase client under PostgreSQL RLS.',
    {
      persistenceMode: 'supabase-direct',
      supabaseConfigured: meta.supabaseConfigured,
      supabaseProjectRef: meta.supabaseProjectRef,
    },
  );
}

export async function routeApiRequest(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  const requestId = getRequestId(req);
  const routePath = resolveApiRoutePath(req);

  try {
    switch (routePath) {
      case '/api':
      case '/api/health':
        await handleHealth(req, res);
        return;
      case '/api/config/supabase':
        await handlePublicSupabaseConfig(req, res);
        return;
      case '/api/capabilities':
        await handleCapabilities(req, res);
        return;
      case '/api/auth/me':
        await handleAuthMe(req, res);
        return;
      case '/api/auth/verify':
        await handleAuthVerify(req, res);
        return;
      case '/api/ai/probe':
        await handleAiProbe(req, res);
        return;
      case '/api/ai/ceo-plan':
        await handleAiCeoPlan(req, res);
        return;
      case '/api/ai/step':
      case '/api/workflows/step':
        await handleAiStep(req, res);
        return;
      case '/api/ai/generate-team':
        await handleGenerateTeam(req, res);
        return;
      case '/api/workflows/start':
        await handleWorkflowStart(req, res);
        return;
      case '/api/workflows/resume':
        await handleWorkflowResume(req, res);
        return;
      case '/api/worker/tick':
        await handleWorkerTick(req, res);
        return;
      case '/api/companies':
        await handleCompaniesRoot(req, res);
        return;
      case '/api/projects':
        await handleProjectsRoot(req, res);
        return;
      case '/api/tasks':
        await handleTasksRoot(req, res);
        return;
      default: {
        const companyMatch = routePath.match(/^\/api\/companies\/([^/]+)(?:\/(.+))?$/);
        if (companyMatch) {
          const companyId = decodeURIComponent(companyMatch[1]);
          const subresource = companyMatch[2] ? decodeURIComponent(companyMatch[2]) : null;
          await handleCompanySubresource(req, res, companyId, subresource);
          return;
        }
        sendError(req, res, 404, 'API_ENDPOINT_MISSING', `API endpoint "${routePath}" not found.`);
        return;
      }
    }
  } catch (err) {
    logEvent('error', 'serverless_router_uncaught', {
      requestId,
      routePath,
      message: err instanceof Error ? err.message : String(err),
    });
    sendError(req, res, 500, 'INTERNAL_ERROR', 'Unexpected server error handling API request.');
  }
}
