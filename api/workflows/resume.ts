import { z } from 'zod';
import {
  allowMethod,
  getPublicMeta,
  readJsonBody,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../_lib/http.ts';

const ORDERED_STEPS = [
  'ceo_plan',
  'pm_requirements',
  'cto_architecture',
  'engineer_artifacts',
  'qa_security_review',
  'ceo_report',
] as const;

const ResumeWorkflowSchema = z.object({
  companyId: z.string().min(1).max(128),
  workflowId: z.string().min(1).max(128),
  completedSteps: z.array(z.enum(ORDERED_STEPS)).default([]),
});

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 16_000);
  } catch (err) {
    sendJson(res, 400, { ok: false, code: 'INVALID_BODY', error: err instanceof Error ? err.message : 'Invalid JSON body.' });
    return;
  }

  const parsed = ResumeWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Invalid workflow resume payload.' });
    return;
  }

  const done = new Set(parsed.data.completedSteps);
  const remaining = ORDERED_STEPS.filter((s) => !done.has(s));

  sendJson(res, 200, {
    ok: true,
    workflowId: parsed.data.workflowId,
    stepEndpoint: '/api/ai/step',
    completedSteps: Array.from(done),
    remainingSteps: remaining,
    nextStep: remaining[0] ?? null,
    done: remaining.length === 0,
    aiConfigured: meta.aiConfigured,
  });
}
