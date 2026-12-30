import {
  allowMethod,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET'])) return;
  const decoded = await verifyBearerToken(req, res);
  if (!decoded) return;

  sendJson(res, 200, {
    ok: true,
    runtime: 'vercel-serverless',
    persistenceMode: 'firestore-direct',
    user: {
      id: 0,
      uid: decoded.uid,
      email: decoded.email ?? '',
      displayName:
        typeof decoded.name === 'string' && decoded.name.trim()
          ? decoded.name.trim()
          : (decoded.email ?? 'Founder').split('@')[0],
      emailVerified: Boolean(decoded.email_verified),
      role: 'founder',
    },
  });
}
