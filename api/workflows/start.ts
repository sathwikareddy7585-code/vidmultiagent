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

const StartWorkflowSchema = z.object({
  companyId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  projectName: z.string().min(2).max(140),
  instruction: z.string().min(10).max(4000),
});

const ORDERED_STEPS = [
  'ceo_plan',
  'pm_requirements',
  'cto_architecture',
  'engineer_artifacts',
  'qa_security_review',
  'ceo_report',
] as const;

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req, 32_000);
  } catch (err) {
    sendJson(res, 400, { ok: false, code: 'INVALID_BODY', error: err instanceof Error ? err.message : 'Invalid JSON body.' });
    return;
  }

  const parsed = StartWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Invalid workflow start payload.' });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    executionMode: 'serverless-step-orchestration',
    stepEndpoint: '/api/ai/step',
    steps: ORDERED_STEPS,
    nextStep: ORDERED_STEPS[0],
    aiConfigured: meta.aiConfigured,
    persistenceMode: 'firestore-direct',
  });
}
