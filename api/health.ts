import { allowMethod, getPublicMeta, sendJson, type ServerlessRequest, type ServerlessResponse } from './_lib/http.ts';

export default function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET'])) return;
  const meta = getPublicMeta();
  sendJson(res, 200, {
    ok: true,
    status: 'healthy',
    runtime: 'vercel-serverless',
    firebaseProjectId: meta.projectId,
    firestoreDatabaseId: meta.firestoreDatabaseId,
    aiConfigured: meta.aiConfigured,
    websocketsAvailable: false,
    realtimeTransport: 'firestore_onSnapshot',
    previewSandboxAvailable: false,
    checkedAt: new Date().toISOString(),
  });
}
