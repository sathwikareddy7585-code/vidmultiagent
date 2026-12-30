import {
  allowMethod,
  getPublicMeta,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from './_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  const meta = getPublicMeta();
  sendJson(res, 200, {
    ok: true,
    runtime: 'vercel-serverless',
    firebaseProjectId: meta.projectId,
    firestoreDatabaseId: meta.firestoreDatabaseId,
    aiModel: meta.aiModel,
    capabilities: [
      { key: 'firebase_auth', status: 'available', details: 'Firebase Google Sign-In with server-side ID token verification.' },
      { key: 'firestore_db', status: 'available', details: `Cloud Firestore (${meta.firestoreDatabaseId}) with hardened security rules.` },
      { key: 'realtime_sync', status: 'available', details: 'Firestore real-time onSnapshot listeners (no persistent WebSocket server needed).' },
      {
        key: 'gemini_inference',
        status: meta.aiConfigured ? 'available' : 'unavailable',
        details: meta.aiConfigured
          ? `Server-side GEMINI_API_KEY configured (${meta.aiModel}). Key never exposed to browser.`
          : 'GEMINI_API_KEY is not set in Vercel Environment Variables. AI Studio managed keys do not transfer automatically.',
      },
      { key: 'browser_zip_export', status: 'available', details: 'Client-side ZIP generation directly from Firestore artifacts (no temp server disk).' },
      { key: 'background_workers', status: 'limited', details: 'Active-session checkpointed step execution with pause and resume (no unattended daemon on free tier).' },
      { key: 'nested_sandbox_preview', status: 'unavailable', details: 'Serverless functions do not run Docker, pip, FastAPI, or arbitrary generated code. Export ZIP to run locally.' },
    ],
    limitations: [
      'Unattended background workers do not run after the browser closes on free-tier serverless hosting.',
      'Generated full-stack apps require local execution or independent deployment after ZIP export.',
      'Server-side GEMINI_API_KEY must be added manually in Vercel if AI inference is desired outside AI Studio.',
    ],
    checkedAt: new Date().toISOString(),
  });
}
