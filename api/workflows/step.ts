import aiStepHandler from '../ai/step.ts';
import type { ServerlessRequest, ServerlessResponse } from '../_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  return aiStepHandler(req, res);
}
