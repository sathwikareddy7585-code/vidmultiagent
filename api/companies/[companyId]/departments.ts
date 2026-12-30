import {
  allowMethod,
  getPublicMeta,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../../_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;
  const meta = getPublicMeta();
  const companyId = typeof req.query?.companyId === 'string' ? req.query.companyId : '';

  sendJson(res, 501, {
    ok: false,
    code: 'FIRESTORE_CLIENT_MODE',
    persistenceMode: 'firestore-direct',
    companyId,
    firebaseProjectId: meta.projectId,
    firestoreDatabaseId: meta.firestoreDatabaseId,
    error: 'Read company departments directly from companies/{companyId}/departments via the authenticated Firestore SDK.',
  });
}
