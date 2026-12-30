import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  allowMethod,
  checkRateLimit,
  getPublicMeta,
  logEvent,
  readJsonBody,
  sanitizeUntrustedBlock,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../_lib/http.ts';

const CeoPlanSchema = z.object({
  companyName: z.string().min(2).max(120),
  industry: z.string().min(2).max(100),
  description: z.string().max(2000).optional(),
  initialIdea: z.string().min(5).max(4000),
  objectives: z.string().max(2000).optional(),
  goals: z.string().max(1000).optional(),
  targetCustomers: z.string().max(1000).optional(),
});

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  if (!checkRateLimit(`ceo_plan:${user.uid}`, 10, 60_000)) {
    sendJson(res, 429, {
      ok: false,
      code: 'RATE_LIMITED',
      error: 'Too many CEO planning requests. Wait briefly and try again.',
    });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    sendJson(res, 400, { ok: false, code: 'INVALID_BODY', error: err instanceof Error ? err.message : 'Invalid JSON body.' });
    return;
  }

  const parsed = CeoPlanSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(res, 400, {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Please provide valid company details before requesting CEO planning.',
    });
    return;
  }

  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  const meta = getPublicMeta();
  if (!apiKey) {
    sendJson(res, 503, {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      error: 'GEMINI_API_KEY is not configured in this deployment environment. Company creation succeeded without simulated CEO output.',
    });
    return;
  }

  const data = parsed.data;
  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({ apiKey });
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

    const rawText = interaction.output_text?.trim() || '';
    if (!rawText) throw new Error('Empty CEO response.');
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
    const output = JSON.parse(cleaned) as Record<string, unknown>;

    logEvent('info', 'ceo_plan_ok', { uid: user.uid, durationMs: Date.now() - startedAt });
    sendJson(res, 200, {
      ok: true,
      model: meta.aiModel,
      durationMs: Date.now() - startedAt,
      output,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isRateLimit = /429|rate limit|resource_exhausted|too_many_requests/i.test(msg);
    logEvent(isRateLimit ? 'warn' : 'error', 'ceo_plan_failed', { uid: user.uid, isRateLimit });
    sendJson(res, isRateLimit ? 429 : 502, {
      ok: false,
      code: isRateLimit ? 'RATE_LIMITED' : 'AI_STEP_FAILED',
      error: isRateLimit
        ? 'Gemini quota limit reached. Your company record is saved; retry CEO planning after quota reset.'
        : 'CEO planning failed right now. Your company record remains safely persisted.',
    });
  }
}
