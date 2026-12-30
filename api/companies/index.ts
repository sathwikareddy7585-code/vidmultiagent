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

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET', 'POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();

  if ((req.method || 'GET').toUpperCase() === 'POST') {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req, 64_000);
    } catch (err) {
      sendJson(res, 400, { ok: false, code: 'INVALID_BODY', error: err instanceof Error ? err.message : 'Invalid JSON body.' });
      return;
    }

    const parsed = CreateCompanySchema.safeParse(body);
    if (!parsed.success) {
      sendJson(res, 400, {
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'Please complete all required company fields with valid values.',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
  }

  sendJson(res, 501, {
    ok: false,
    code: 'FIRESTORE_CLIENT_MODE',
    persistenceMode: 'firestore-direct',
    firebaseProjectId: meta.projectId,
    firestoreDatabaseId: meta.firestoreDatabaseId,
    error:
      'Serverless deployment uses authenticated Cloud Firestore client writes under security rules (no Admin IAM/PostgreSQL required on Spark tier).',
  });
}
