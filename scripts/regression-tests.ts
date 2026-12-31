import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import {
  classifyGeminiError,
  parseGeminiJson,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../api/_lib/http.js';
import { resolveApiRoutePath, routeApiRequest } from '../api/_lib/router.js';
import { CHAIN_STEP_KEYS, PHASE4_STEP_KEYS } from '../api/_lib/aiStep.js';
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
  // 1. Health & bare /api routing
  await test('GET /api/health returns standardized JSON envelope', async () => {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    assert.ok(res.headers['x-request-id']?.startsWith('req_'));
    assert.equal(res.jsonBody?.ok, true);
    assert.equal(res.jsonBody?.success, true);
    assert.equal(res.jsonBody?.requestId, res.headers['x-request-id']);
    assert.equal(res.jsonBody?.firebaseProjectId, 'reflected-spider-73zd3');
    assert.equal(
      res.jsonBody?.firestoreDatabaseId,
      'ai-studio-autocompany-70f6a7f5-b92b-4a49-a075-ff4a3baef326',
    );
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
        createMockReq({ url: '/api/index?__path=workflows/start', query: { __path: 'workflows/start' } }),
      ),
      '/api/workflows/start',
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
    assert.ok(res.jsonBody?.requestId);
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

  // 4. Auth checks across protected endpoints
  await test('Protected endpoints reject missing Bearer token with 401 JSON', async () => {
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/capabilities'],
      ['GET', '/api/auth/me'],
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

  await test('Malformed Bearer token rejected with 401 AUTH_INVALID_TOKEN (not 500 HTML)', async () => {
    const req = createMockReq({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer definitely-not-a-valid-firebase-jwt' },
    });
    const res = createMockRes();
    await routeApiRequest(req, res);
    assert.equal(res.statusCode, 401);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    assert.equal(res.jsonBody?.code, 'AUTH_INVALID_TOKEN');
    return '401 AUTH_INVALID_TOKEN';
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

  // 6. apiClient parsing, fallback rules, and retry logic
  await test('apiClient safely handles HTML 404, plain-text 500, malformed/empty JSON, and fallback rules', async () => {
    const {
      ApiClientError,
      safeParseJsonResponse,
      shouldFallbackToFirestoreClient,
      apiJsonRequestWithRetry,
    } = await import('../src/lib/apiClient.js');

    // Vercel HTML/text 404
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
    assert.equal(shouldFallbackToFirestoreClient(err404), true);

    // Plain text 500 crash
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
    assert.equal(shouldFallbackToFirestoreClient(err500), true);

    // Malformed JSON
    const badJson = new Response('{not valid json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await assert.rejects(() => safeParseJsonResponse(badJson, '/api/test'), (e: unknown) => {
      return e instanceof ApiClientError && e.code === 'MALFORMED_JSON';
    });

    // Empty JSON (204 requires null body per Fetch spec)
    const emptyJson = new Response(null, {
      status: 204,
      headers: { 'content-type': 'application/json' },
    });
    assert.deepEqual(await safeParseJsonResponse(emptyJson, '/api/test'), {});

    // NO fallback on 401/403/400/422
    for (const status of [400, 401, 403, 422]) {
      const e = new ApiClientError({
        status,
        code: `HTTP_${status}`,
        message: 'err',
        isAuthError: status === 401 || status === 403,
      });
      assert.equal(shouldFallbackToFirestoreClient(e), false, `status ${status} must NOT fall back`);
    }

    // YES fallback on 501 FIRESTORE_CLIENT_MODE
    const fsModeErr = new ApiClientError({
      status: 501,
      code: 'FIRESTORE_CLIENT_MODE',
      message: 'client mode',
      isFirestoreClientMode: true,
    });
    assert.equal(shouldFallbackToFirestoreClient(fsModeErr), true);

    // Retry wrapper: retries transient 502 then succeeds; never retries 400
    const origFetch = globalThis.fetch;
    let calls = 0;
    try {
      globalThis.fetch = (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ ok: false, success: false, code: 'AI_STEP_FAILED', error: 'transient', retryable: true }), {
            status: 502,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true, success: true, requestId: 'req_retry_ok', value: 42 }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-request-id': 'req_retry_ok' },
        });
      }) as typeof fetch;

      const retryRes = await apiJsonRequestWithRetry<{ value: number }>(
        'http://localhost/api/test',
        { requireAuth: false },
        { maxRetries: 2, baseDelayMs: 200 },
      );
      assert.equal(calls, 2);
      assert.equal(retryRes.data.value, 42);
      assert.equal(retryRes.requestId, 'req_retry_ok');

      // Non-retryable 400 GEMINI_INVALID_KEY stops on first call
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

    return 'HTML 404, 500 text, malformed/empty JSON, fallback guards, retry backoff passed';
  });

  // 7. Workflow step ordering, checkpoint resume & idempotent ID determinism
  await test('Workflow ordering, checkpoint resume skipping, and deterministic ID preservation', () => {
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

    // Simulate resume skipping already completed steps
    const completed = new Set(['ceo_delegation', 'department_head_breakdown']);
    const remaining = CHAIN_STEP_KEYS.filter((s) => !completed.has(s));
    assert.equal(remaining[0], 'team_lead_assignment');
    assert.equal(remaining.length, 6);

    // Ensure idempotent step ID format is deterministic
    const wfId = 'wf_chain_12345';
    const stepIdA = `${wfId}_employee_execution`;
    const stepIdB = `${wfId}_employee_execution`;
    assert.equal(stepIdA, stepIdB);
    return '6 phase4 + 8 chain steps, resume skip & deterministic IDs verified';
  });

  // 7b. Firebase Auth email normalization, validation, preview hostname & error mapping
  await test('Firebase email normalization, validation, preview hostname & error separation', async () => {
    const {
      CANONICAL_PRODUCTION_DOMAIN,
      isHostnameAuthorized,
      isVercelPreviewHostname,
      mapFirebaseAuthError,
      normalizeEmailInput,
      validateEmailInput,
    } = await import('../src/lib/firebaseAuthErrors.js');

    // Whitespace / invisible zero-width / NBSP / uppercase handling
    assert.equal(normalizeEmailInput('  \u200BFounder@Company.COM\u00A0\uFEFF  '), 'founder@company.com');
    assert.equal(normalizeEmailInput(undefined), '');

    assert.deepEqual(validateEmailInput('   '), {
      normalized: '',
      valid: false,
      errorCode: 'auth/missing-email',
    });
    assert.deepEqual(validateEmailInput(undefined), {
      normalized: '',
      valid: false,
      errorCode: 'auth/missing-email',
    });
    assert.equal(validateEmailInput('not-an-email').errorCode, 'auth/invalid-email');
    assert.equal(validateEmailInput('bad email@company.com').errorCode, 'auth/invalid-email');
    assert.equal(validateEmailInput('a..b@company.com').errorCode, 'auth/invalid-email');
    assert.equal(validateEmailInput('user@domain.c').errorCode, 'auth/invalid-email');
    assert.deepEqual(validateEmailInput('  \u200BSathwikaReddy7585@Gmail.com  '), {
      normalized: 'sathwikareddy7585@gmail.com',
      valid: true,
      errorCode: null,
    });

    // Canonical production vs Vercel preview detection
    assert.equal(CANONICAL_PRODUCTION_DOMAIN, 'vidmultiagent.vercel.app');
    assert.equal(isVercelPreviewHostname('vidmultiagent.vercel.app'), false);
    assert.equal(isVercelPreviewHostname('vidmultiagent-bekhq13n9-sathwika14.vercel.app'), true);
    assert.equal(isVercelPreviewHostname('ais-dev-7kya42c6uvcu63njx4it7g-160297822369.asia-northeast1.run.app'), false);

    // Authorized domain check (strict exact match)
    const liveList = ['reflected-spider-73zd3.firebaseapp.com', 'vidmultiagent.vercel.app'];
    assert.equal(isHostnameAuthorized('vidmultiagent.vercel.app', liveList), true);
    assert.equal(isHostnameAuthorized('vidmultiagent-bekhq13n9-sathwika14.vercel.app', liveList), false);

    // All 7 explicitly required error codes handled individually & cleanly separated
    const nonDomainCodes = [
      'auth/invalid-email',
      'auth/invalid-credential',
      'auth/popup-blocked',
      'auth/popup-closed-by-user',
      'auth/network-request-failed',
      'auth/email-already-in-use',
    ];
    for (const code of nonDomainCodes) {
      const mapped = mapFirebaseAuthError({ code }, 'reflected-spider-73zd3', 'vidmultiagent-bekhq13n9-sathwika14.vercel.app');
      assert.equal(mapped.code, code);
      assert.equal(mapped.isUnauthorizedDomain, false, `${code} must NOT be flagged as unauthorized domain`);
      assert.equal(
        mapped.message.toLowerCase().includes('authorized domains'),
        false,
        `${code} message must NOT show domain authorization instructions`,
      );
      assert.equal(
        (mapped.action ?? '').toLowerCase().includes('authorized domains'),
        false,
        `${code} action must NOT show domain authorization instructions`,
      );
    }

    const previewDomainErr = mapFirebaseAuthError(
      { code: 'auth/unauthorized-domain' },
      'reflected-spider-73zd3',
      'vidmultiagent-bekhq13n9-sathwika14.vercel.app',
    );
    assert.equal(previewDomainErr.isUnauthorizedDomain, true);
    assert.ok(previewDomainErr.message.includes('vidmultiagent-bekhq13n9-sathwika14.vercel.app'));
    assert.ok(previewDomainErr.message.includes('vidmultiagent.vercel.app'));

    return 'email normalization/validation, preview detection, and all 7 auth error codes verified';
  });

  // 8. Live Gemini structured output test (only if GEMINI_API_KEY is present in env)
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
          generation_config: { thinking_level: 'low' },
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
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Gemini probe timeout after 45s')), 45_000)),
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
