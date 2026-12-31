import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import {
  classifyGeminiError,
  parseGeminiJson,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../api/_lib/http.js';
import { resolveApiRoutePath, routeApiRequest } from '../api/_lib/router.js';
import { CHAIN_STEP_KEYS, PHASE4_STEP_KEYS, STEP_SPECS } from '../api/_lib/aiStep.js';
import { resolveGeminiModel } from '../api/_lib/model.js';

interface TestResult {
  name: string;
  status: 'PASS' | 'FAIL' | 'SKIP';
  detail: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => Promise<string | void> | string | void) {
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail: detail || 'ok' });
  } catch (err) {
    results.push({
      name,
      status: 'FAIL',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

function createMockReq(options: {
  method?: string;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
}): ServerlessRequest {
  const ee = new EventEmitter() as ServerlessRequest;
  ee.method = options.method ?? 'GET';
  ee.url = options.url ?? '/api/health';
  ee.query = options.query;
  ee.headers = options.headers ?? {};
  ee.body = options.body;
  return ee;
}

function createMockRes(): ServerlessResponse & {
  headers: Record<string, string>;
  rawBody: string;
  jsonBody: Record<string, unknown> | null;
} {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    headers,
    rawBody: '',
    jsonBody: null as Record<string, unknown> | null,
    setHeader(name: string, value: string | string[] | number) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return this;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        this.rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      this.writableEnded = true;
      this.headersSent = true;
      try {
        this.jsonBody = this.rawBody ? (JSON.parse(this.rawBody) as Record<string, unknown>) : null;
      } catch {
        this.jsonBody = null;
      }
      return this;
    },
  };
  return res as unknown as ServerlessResponse & {
    headers: Record<string, string>;
    rawBody: string;
    jsonBody: Record<string, unknown> | null;
  };
}

async function run() {
  // 1. Health & bare /api routing (Supabase mode)
  await test('GET /api/health returns standardized Supabase JSON envelope', async () => {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    assert.ok(res.headers['x-request-id']?.startsWith('req_'));
    assert.equal(res.jsonBody?.ok, true);
    assert.equal(res.jsonBody?.success, true);
    assert.equal(res.jsonBody?.persistenceMode, 'supabase-direct');
    assert.equal(res.jsonBody?.realtimeTransport, 'supabase_realtime');
    assert.equal('firebaseProjectId' in (res.jsonBody ?? {}), false);
    assert.equal('firestoreDatabaseId' in (res.jsonBody ?? {}), false);
    return `200 JSON requestId=${res.jsonBody?.requestId} model=${res.jsonBody?.aiModel}`;
  });

  await test('GET /api (bare rewrite target) resolves to health', async () => {
    const req = createMockReq({ method: 'GET', url: '/api/index' });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonBody?.status, 'healthy');
    return '200 healthy';
  });

  await test('GET /api/config/supabase validates URL/key separately and never exposes secrets', async () => {
    const saved = {
      VITE_SUPABASE_URL: process.env['VITE_SUPABASE_URL'],
      SUPABASE_URL: process.env['SUPABASE_URL'],
      VITE_SUPABASE_PUBLISHABLE_KEY: process.env['VITE_SUPABASE_PUBLISHABLE_KEY'],
      VITE_SUPABASE_ANON_KEY: process.env['VITE_SUPABASE_ANON_KEY'],
      SUPABASE_SERVICE_ROLE_KEY: process.env['SUPABASE_SERVICE_ROLE_KEY'],
      GEMINI_API_KEY: process.env['GEMINI_API_KEY'],
      WORKER_CRON_SECRET: process.env['WORKER_CRON_SECRET'],
    };
    const restore = () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };

    try {
      // 1. Missing env vars
      delete process.env['VITE_SUPABASE_URL'];
      delete process.env['SUPABASE_URL'];
      delete process.env['VITE_SUPABASE_PUBLISHABLE_KEY'];
      delete process.env['VITE_SUPABASE_ANON_KEY'];
      process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'sb_secret_never_leak_this_value';
      process.env['GEMINI_API_KEY'] = 'gm_never_leak_this';
      process.env['WORKER_CRON_SECRET'] = 'wk_never_leak_this';

      const missRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'GET', url: '/api/config/supabase' }), missRes);
      assert.equal(missRes.statusCode, 200);
      assert.equal(missRes.jsonBody?.configured, false);
      assert.equal(missRes.rawBody.includes('sb_secret_never_leak'), false);
      assert.equal(missRes.rawBody.includes('gm_never_leak'), false);
      assert.equal(missRes.rawBody.includes('wk_never_leak'), false);

      // 2. Malformed URL + secret key accidentally placed in publishable var
      process.env['VITE_SUPABASE_URL'] = 'https://supabase.com/dashboard/project/abc123';
      process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] = 'sb_secret_wrong_key_for_browser_123456';
      const badRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'GET', url: '/api/config/supabase' }), badRes);
      assert.equal(badRes.jsonBody?.configured, false);
      assert.equal(badRes.rawBody.includes('sb_secret_wrong_key'), false);
      const issues = badRes.jsonBody?.issues as Array<{ code: string }> | undefined;
      assert.ok(issues?.some((i) => i.code === 'MALFORMED_URL'));
      assert.ok(issues?.some((i) => i.code === 'SECRET_KEY_BLOCKED'));

      // 2b. Swapped publishable key pasted into VITE_SUPABASE_URL
      process.env['VITE_SUPABASE_URL'] = 'sb_publishable_swapped_test_value_123456';
      process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] = 'sb_publishable_valid_test_key_1234567890';
      const swappedRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'GET', url: '/api/config/supabase' }), swappedRes);
      assert.equal(swappedRes.jsonBody?.configured, false);
      assert.equal(swappedRes.rawBody.includes('sb_publishable_swapped_test_value'), false);
      const swapIssues = swappedRes.jsonBody?.issues as Array<{ field: string; code: string; message: string }> | undefined;
      assert.ok(swapIssues?.some((i) => i.field === 'url' && i.code === 'MALFORMED_URL' && i.message.includes('API key instead of a Project URL')));

      // 3. Valid public URL + publishable key (and secrets still never included)
      process.env['VITE_SUPABASE_URL'] = 'https://demoabc.supabase.co/rest/v1/';
      process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] = 'sb_publishable_valid_test_key_1234567890';
      const okRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'GET', url: '/api/config/supabase' }), okRes);
      assert.equal(okRes.jsonBody?.configured, true);
      assert.equal(okRes.jsonBody?.url, 'https://demoabc.supabase.co');
      assert.equal(okRes.jsonBody?.projectRef, 'demoabc');
      assert.equal(okRes.rawBody.includes('sb_secret_never_leak'), false);
      assert.equal(okRes.rawBody.includes('gm_never_leak'), false);
      assert.equal(okRes.rawBody.includes('wk_never_leak'), false);

      // 4. DELETE rejected with 405
      const delRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'DELETE', url: '/api/config/supabase' }), delRes);
      assert.equal(delRes.statusCode, 405);
    } finally {
      restore();
    }
    return 'missing + malformed URL + secret key block + valid normalize + zero secret leaks verified';
  });

  // 2. Vercel ?__path= rewrite resolution
  await test('resolveApiRoutePath handles Vercel ?__path= rewrites', () => {
    assert.equal(
      resolveApiRoutePath(createMockReq({ url: '/api/index?__path=companies', query: { __path: 'companies' } })),
      '/api/companies',
    );
    assert.equal(
      resolveApiRoutePath(
        createMockReq({
          url: '/api/index?__path=companies/co_123/agents',
          query: { __path: 'companies/co_123/agents' },
        }),
      ),
      '/api/companies/co_123/agents',
    );
    assert.equal(
      resolveApiRoutePath(
        createMockReq({ url: '/api/index?__path=worker/tick', query: { __path: 'worker/tick' } }),
      ),
      '/api/worker/tick',
    );
    assert.equal(resolveApiRoutePath(createMockReq({ url: '/api/index' })), '/api');
    assert.equal(resolveApiRoutePath(createMockReq({ url: '/api/health/' })), '/api/health');
    return '5 path cases verified';
  });

  // 3. Missing route & method validation
  await test('GET /api/does-not-exist returns 404 JSON API_ENDPOINT_MISSING', async () => {
    const req = createMockReq({ method: 'GET', url: '/api/does-not-exist' });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 404);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    assert.equal(res.jsonBody?.ok, false);
    assert.equal(res.jsonBody?.success, false);
    assert.equal(res.jsonBody?.code, 'API_ENDPOINT_MISSING');
    return `404 ${res.jsonBody?.code}`;
  });

  await test('DELETE /api/health returns 405 JSON METHOD_NOT_ALLOWED', async () => {
    const req = createMockReq({ method: 'DELETE', url: '/api/health' });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.jsonBody?.code, 'METHOD_NOT_ALLOWED');
    assert.equal(res.headers['allow'], 'GET');
    return '405 Allow: GET';
  });

  // 4. Auth checks across protected endpoints & worker tick secret protection
  await test('Protected endpoints reject missing Bearer token with 401 JSON', async () => {
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/capabilities'],
      ['GET', '/api/auth/me'],
      ['GET', '/api/auth/verify'],
      ['POST', '/api/ai/probe'],
      ['POST', '/api/ai/step'],
      ['POST', '/api/ai/ceo-plan'],
      ['POST', '/api/ai/generate-team'],
      ['POST', '/api/workflows/start'],
      ['POST', '/api/workflows/resume'],
      ['POST', '/api/companies'],
      ['POST', '/api/projects'],
      ['POST', '/api/tasks'],
      ['GET', '/api/companies/co_123/departments'],
    ];
    for (const [method, url] of endpoints) {
      const req = createMockReq({ method, url });
      const res = createMockRes();
      await routeApiRequest(req, res);
      assert.equal(res.statusCode, 401, `${method} ${url} expected 401 got ${res.statusCode}`);
      assert.equal(res.jsonBody?.ok, false);
      assert.equal(res.jsonBody?.code, 'AUTH_REQUIRED');
      assert.match(res.headers['content-type'] || '', /application\/json/);
    }
    return `${endpoints.length} endpoints returned 401 AUTH_REQUIRED`;
  });

  await test('Malformed Supabase Bearer token rejected cleanly with 401 or 503 JSON', async () => {
    const req = createMockReq({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer definitely-not-a-valid-supabase-jwt' },
    });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.ok([401, 503].includes(res.statusCode), `expected 401 or 503 got ${res.statusCode}`);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    assert.ok(
      res.jsonBody?.code === 'AUTH_INVALID_TOKEN' || res.jsonBody?.code === 'SUPABASE_NOT_CONFIGURED',
      `unexpected code ${String(res.jsonBody?.code)}`,
    );
    return `${res.statusCode} ${res.jsonBody?.code}`;
  });

  await test('POST /api/worker/tick enforces WORKER_CRON_SECRET & POST method', async () => {
    const getReq = createMockReq({ method: 'GET', url: '/api/worker/tick' });
    const getRes = createMockRes();
    await routeApiRequest(getReq, getRes);
    assert.equal(getRes.statusCode, 405);

    const prevSecret = process.env['WORKER_CRON_SECRET'];
    try {
      delete process.env['WORKER_CRON_SECRET'];
      const noSecretRes = createMockRes();
      await routeApiRequest(createMockReq({ method: 'POST', url: '/api/worker/tick' }), noSecretRes);
      assert.equal(noSecretRes.statusCode, 503);
      assert.equal(noSecretRes.jsonBody?.code, 'WORKER_SECRET_NOT_CONFIGURED');

      process.env['WORKER_CRON_SECRET'] = 'test-secret-123456';
      const badTokenRes = createMockRes();
      await routeApiRequest(
        createMockReq({
          method: 'POST',
          url: '/api/worker/tick',
          headers: { authorization: 'Bearer wrong-secret' },
        }),
        badTokenRes,
      );
      assert.equal(badTokenRes.statusCode, 401);
      assert.equal(badTokenRes.jsonBody?.code, 'WORKER_UNAUTHORIZED');
    } finally {
      if (prevSecret === undefined) delete process.env['WORKER_CRON_SECRET'];
      else process.env['WORKER_CRON_SECRET'] = prevSecret;
    }
    return '405 + 503 missing secret + 401 wrong secret verified';
  });

  // 5. Gemini error classification & strict JSON parser
  await test('classifyGeminiError maps all failure modes accurately', () => {
    const timeout = classifyGeminiError(new Error('Model step timed out before serverless limit.'), 'gemini-helium');
    assert.equal(timeout.status, 504);
    assert.equal(timeout.code, 'AI_TIMEOUT');
    assert.equal(timeout.retryable, true);

    const quota = classifyGeminiError(Object.assign(new Error('RESOURCE_EXHAUSTED: quota exceeded'), { status: 429 }));
    assert.equal(quota.status, 429);
    assert.equal(quota.code, 'RATE_LIMITED');
    assert.equal(quota.retryable, true);

    const badKey = classifyGeminiError(new Error('API_KEY_INVALID: API key not valid.'));
    assert.equal(badKey.status, 400);
    assert.equal(badKey.code, 'GEMINI_INVALID_KEY');
    assert.equal(badKey.retryable, false);

    const denied = classifyGeminiError(Object.assign(new Error('PERMISSION_DENIED'), { status: 403 }));
    assert.equal(denied.status, 403);
    assert.equal(denied.code, 'GEMINI_PERMISSION_DENIED');
    assert.equal(denied.retryable, false);

    const missingModel = classifyGeminiError(
      Object.assign(new Error('Model not found: gemini-unknown'), { status: 404 }),
      'gemini-unknown',
    );
    assert.equal(missingModel.status, 404);
    assert.equal(missingModel.code, 'GEMINI_MODEL_NOT_FOUND');
    assert.equal(missingModel.retryable, false);

    const malformed = classifyGeminiError(new Error('Invalid structured JSON response from model.'));
    assert.equal(malformed.status, 502);
    assert.equal(malformed.code, 'AI_INVALID_OUTPUT');
    assert.equal(malformed.retryable, true);

    const generic = classifyGeminiError(new Error('Unexpected socket hang up'));
    assert.equal(generic.status, 502);
    assert.equal(generic.code, 'AI_STEP_FAILED');
    assert.equal(generic.retryable, true);
    return '7 Gemini error classes verified';
  });

  await test('parseGeminiJson strips code fences and enforces Zod schema', () => {
    const schema = z.object({ summary: z.string().min(1), count: z.number() });
    const ok = parseGeminiJson('```json\n{"summary":"All clear","count":3}\n```', schema);
    assert.deepEqual(ok, { summary: 'All clear', count: 3 });

    assert.throws(() => parseGeminiJson('', schema), /Empty model response/);
    assert.throws(() => parseGeminiJson('The page could not be found', schema), /Invalid structured JSON/);
    assert.throws(() => parseGeminiJson('{"summary":"oops"}', schema), /Invalid structured output schema/);
    return 'valid + fence-strip + 3 invalid cases passed';
  });

  // 6. apiClient parsing, Supabase fallback rules, and retry logic
  await test('apiClient safely handles HTML 404, plain-text 500, malformed/empty JSON, and Supabase fallback rules', async () => {
    const {
      ApiClientError,
      safeParseJsonResponse,
      shouldFallbackToSupabaseClient,
      apiJsonRequestWithRetry,
    } = await import('../src/lib/apiClient.js');

    const html404 = new Response('The page could not be found\nNOT_FOUND', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
    let err404: unknown;
    try {
      await safeParseJsonResponse(html404, '/api/companies');
    } catch (e) {
      err404 = e;
    }
    assert.ok(err404 instanceof ApiClientError);
    assert.equal(err404.code, 'API_ENDPOINT_MISSING');
    assert.equal(err404.isNonJson, true);
    assert.equal(shouldFallbackToSupabaseClient(err404), true);

    const text500 = new Response('Internal Server Error', {
      status: 500,
      headers: { 'content-type': 'text/plain' },
    });
    let err500: unknown;
    try {
      await safeParseJsonResponse(text500, '/api/companies');
    } catch (e) {
      err500 = e;
    }
    assert.ok(err500 instanceof ApiClientError);
    assert.equal(shouldFallbackToSupabaseClient(err500), true);

    const badJson = new Response('{not valid json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await assert.rejects(() => safeParseJsonResponse(badJson, '/api/test'), (e: unknown) => {
      return e instanceof ApiClientError && e.code === 'MALFORMED_JSON';
    });

    const emptyJson = new Response(null, {
      status: 204,
      headers: { 'content-type': 'application/json' },
    });
    assert.deepEqual(await safeParseJsonResponse(emptyJson, '/api/test'), {});

    for (const status of [400, 401, 403, 422]) {
      const e = new ApiClientError({
        status,
        code: `HTTP_${status}`,
        message: 'err',
        isAuthError: status === 401 || status === 403,
      });
      assert.equal(shouldFallbackToSupabaseClient(e), false, `status ${status} must NOT fall back`);
    }

    const sbModeErr = new ApiClientError({
      status: 501,
      code: 'SUPABASE_CLIENT_MODE',
      message: 'client mode',
      isSupabaseClientMode: true,
    });
    assert.equal(shouldFallbackToSupabaseClient(sbModeErr), true);

    const origFetch = globalThis.fetch;
    let calls = 0;
    try {
      globalThis.fetch = (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ ok: false, success: false, code: 'AI_STEP_FAILED', error: 'transient', retryable: true }),
            { status: 502, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, success: true, requestId: 'req_retry_ok', value: 42 }),
          { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_retry_ok' } },
        );
      }) as typeof fetch;

      const retryRes = await apiJsonRequestWithRetry<{ value: number }>(
        'http://localhost/api/test',
        { requireAuth: false },
        { maxRetries: 2, baseDelayMs: 200 },
      );
      assert.equal(calls, 2);
      assert.equal(retryRes.data.value, 42);
      assert.equal(retryRes.requestId, 'req_retry_ok');

      calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response(
          JSON.stringify({ ok: false, success: false, code: 'GEMINI_INVALID_KEY', error: 'bad key', retryable: false }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;
      await assert.rejects(() =>
        apiJsonRequestWithRetry('http://localhost/api/test', { requireAuth: false }, { maxRetries: 2, baseDelayMs: 200 }),
      );
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = origFetch;
    }

    return 'HTML 404, 500 text, malformed/empty JSON, Supabase fallback guards, retry backoff passed';
  });

  // 7. Workflow step ordering & clean Supabase prompts
  await test('Workflow ordering, checkpoint resume skipping, and zero Firebase prompt references', () => {
    assert.deepEqual([...PHASE4_STEP_KEYS], [
      'ceo_plan',
      'pm_requirements',
      'cto_architecture',
      'engineer_artifacts',
      'qa_security_review',
      'ceo_report',
    ]);
    assert.deepEqual([...CHAIN_STEP_KEYS], [
      'ceo_delegation',
      'department_head_breakdown',
      'team_lead_assignment',
      'employee_execution',
      'team_lead_review',
      'employee_revision',
      'department_report',
      'ceo_synthesis',
    ]);
    for (const [k, spec] of Object.entries(STEP_SPECS)) {
      assert.equal(/firebase|firestore/i.test(spec.role), false, `step ${k} prompt must not mention Firebase/Firestore`);
    }
    const completed = new Set(['ceo_delegation', 'department_head_breakdown']);
    const remaining = CHAIN_STEP_KEYS.filter((s) => !completed.has(s));
    assert.equal(remaining[0], 'team_lead_assignment');
    assert.equal(remaining.length, 6);
    return '6 phase4 + 8 chain steps, resume skip & clean Supabase prompts verified';
  });

  // 8. Supabase SQL migration structural & RLS hardening assertions
  await test('Supabase SQL migrations enforce strict RLS, Realtime publication, and service_role worker RPC', async () => {
    const schemaSql = await readFile(path.resolve(process.cwd(), 'supabase/migrations/0001_initial_schema.sql'), 'utf8');
    const workerSql = await readFile(path.resolve(process.cwd(), 'supabase/migrations/0002_realtime_and_worker.sql'), 'utf8');

    assert.match(schemaSql, /create table if not exists public\.profiles/i);
    assert.match(schemaSql, /create table if not exists public\.companies/i);
    assert.match(schemaSql, /create table if not exists public\.company_members/i);
    assert.match(schemaSql, /create table if not exists public\.workflow_executions/i);
    assert.match(schemaSql, /create table if not exists public\.workflow_steps/i);
    assert.match(schemaSql, /create table if not exists public\.migration_id_map/i);
    assert.match(schemaSql, /create or replace function public\.is_company_member/i);
    assert.match(schemaSql, /create or replace function public\.is_company_admin/i);
    assert.match(schemaSql, /enable row level security/i);
    // Zero unrestricted public policies
    assert.equal(/using\s*\(\s*true\s*\)/i.test(schemaSql), false, 'RLS policies must never use unrestricted USING (true)');
    assert.equal(/with check\s*\(\s*true\s*\)/i.test(schemaSql), false, 'RLS policies must never use unrestricted WITH CHECK (true)');

    assert.match(workerSql, /alter publication supabase_realtime add table/i);
    assert.match(workerSql, /for update skip locked/i);
    assert.match(workerSql, /revoke all on function public\.claim_next_workflow_step.*from anon/is);
    assert.match(workerSql, /revoke all on function public\.claim_next_workflow_step.*from authenticated/is);
    assert.match(workerSql, /grant execute on function public\.claim_next_workflow_step.*to service_role/is);
    return 'schema tables, zero USING(true), Realtime publication & service_role RPC verified';
  });

  // 9. Supabase constants/helpers check
  await test('Supabase constants and validation helpers behave correctly', async () => {
    const {
      ID_PATTERN,
      LIMITS,
      sanitizeId,
      sanitizeSlug,
      sanitizeCode,
    } = await import('../src/lib/supabase/constants.js');
    assert.equal(ID_PATTERN.test('co_autocompany_123'), true);
    assert.equal(ID_PATTERN.test('../bad id'), false);
    assert.ok(LIMITS.COMPANY_NAME_MAX >= 100);
    assert.equal(sanitizeId('co 123/bad!'), 'co_123_bad_');
    assert.equal(sanitizeSlug('Auto Company Inc!'), 'auto-company-inc');
    assert.equal(sanitizeCode('qa-sec'), 'QA-SEC');
    return 'ID_PATTERN, LIMITS & sanitizers verified';
  });

  // 10. Live Gemini structured output test (only if GEMINI_API_KEY is present in env)
  const geminiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!geminiKey) {
    results.push({
      name: 'Live Gemini structured JSON output check',
      status: 'SKIP',
      detail: 'GEMINI_API_KEY not set in this shell environment (run with GEMINI_API_KEY configured to verify live inference).',
    });
  } else {
    await test('Live Gemini structured JSON output check', async () => {
      const model = resolveGeminiModel();
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const schema = z.object({
        selectedDepartment: z.string().min(1),
        needsFounderApproval: z.boolean(),
        summary: z.string().min(5),
      });
      const started = Date.now();
      const interaction = await Promise.race([
        ai.interactions.create({
          model,
          system_instruction: 'Return valid JSON selecting the best department for a software MVP checklist.',
          input: 'Available departments: Engineering, Product, Sales. Directive: Prepare a technical QA checklist.',
          generation_config: { thinking_level: 'minimal' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                selectedDepartment: { type: 'string' },
                needsFounderApproval: { type: 'boolean' },
                summary: { type: 'string' },
              },
              required: ['selectedDepartment', 'needsFounderApproval', 'summary'],
            },
          },
          store: false,
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Gemini probe timeout after 60s')), 60_000)),
      ]);
      const parsed = parseGeminiJson(interaction.output_text || '', schema);
      return `model=${model} dept=${parsed.selectedDepartment} approval=${parsed.needsFounderApproval} durationMs=${Date.now() - started}`;
    });
  }

  let failed = 0;
  for (const r of results) {
    const icon = r.status === 'PASS' ? '✓' : r.status === 'SKIP' ? '○' : '✗';
    console.log(`${icon} [${r.status}] ${r.name} — ${r.detail}`);
    if (r.status === 'FAIL') failed += 1;
  }
  const passed = results.filter((r) => r.status === 'PASS').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped (${results.length} total).`);
  if (failed > 0) process.exit(1);
}

void run();
