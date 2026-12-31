import { routeApiRequest } from './_lib/router.js';
import { sendError, type ServerlessRequest, type ServerlessResponse } from './_lib/http.js';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  try {
    await routeApiRequest(req, res);
  } catch {
    sendError(req, res, 500, 'INTERNAL_ERROR', 'Unhandled serverless function error.');
  }
}
