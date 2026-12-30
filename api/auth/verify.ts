import {
  allowMethod,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['GET', 'POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  sendJson(res, 200, {
    ok: true,
    uid: user.uid,
    email: user.email ?? null,
    emailVerified: Boolean(user.email_verified),
    name: typeof user.name === 'string' ? user.name : null,
    authTime: user.auth_time,
  });
}
