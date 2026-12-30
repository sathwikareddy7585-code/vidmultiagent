import { z } from 'zod';
import {
  allowMethod,
  getPublicMeta,
  readJsonBody,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from './_lib/http.ts';

const CreateTaskSchema = z.object({
  companyId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  title: z.string().min(2).max(200),
  description: z.string().max(4000).optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
});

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

  const parsed = CreateTaskSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Invalid task payload.' });
    return;
  }

  sendJson(res, 501, {
    ok: false,
    code: 'FIRESTORE_CLIENT_MODE',
    persistenceMode: 'firestore-direct',
    firebaseProjectId: meta.projectId,
    firestoreDatabaseId: meta.firestoreDatabaseId,
    error: 'Create task documents via the authenticated Firestore SDK under companies/{companyId}/tasks.',
  });
}
