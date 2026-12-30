import { GoogleGenAI } from '@google/genai';
import {
  allowMethod,
  checkRateLimit,
  getPublicMeta,
  logEvent,
  sendJson,
  verifyBearerToken,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../_lib/http.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (!allowMethod(req, res, ['POST'])) return;
  const user = await verifyBearerToken(req, res);
  if (!user) return;

  if (!checkRateLimit(`probe:${user.uid}`, 5, 60_000)) {
    sendJson(res, 429, { ok: false, error: 'Too many AI probe requests. Please wait a minute.' });
    return;
  }

  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  const meta = getPublicMeta();
  if (!apiKey) {
    sendJson(res, 503, {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      error:
        'GEMINI_API_KEY is not configured in this deployment environment. Add it as a server-side Vercel Environment Variable to enable AI inference.',
    });
    return;
  }

  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({ apiKey });
    const interaction = await Promise.race([
      ai.interactions.create({
        model: meta.aiModel,
        system_instruction: 'Confirm structured JSON readiness concisely.',
        input: 'Return JSON confirming AutoCompany serverless AI readiness.',
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              ack: { type: 'string' },
            },
            required: ['status', 'ack'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('AI probe timed out after 45000ms.')), 45_000),
      ),
    ]);

    const parsed = JSON.parse((interaction.output_text || '{}').trim()) as { status?: string; ack?: string };
    logEvent('info', 'ai_probe_ok', { uid: user.uid, durationMs: Date.now() - startedAt, model: meta.aiModel });
    sendJson(res, 200, {
      ok: true,
      model: meta.aiModel,
      durationMs: Date.now() - startedAt,
      sample: `${parsed.status ?? 'ok'}: ${parsed.ack ?? 'ready'}`.slice(0, 160),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isRateLimit = /429|rate limit|resource_exhausted|too_many_requests/i.test(msg);
    logEvent(isRateLimit ? 'warn' : 'error', 'ai_probe_failed', { uid: user.uid, isRateLimit });
    sendJson(res, isRateLimit ? 429 : 502, {
      ok: false,
      code: isRateLimit ? 'RATE_LIMITED' : 'AI_PROBE_FAILED',
      error: isRateLimit
        ? 'Gemini rate limit reached. Progress is preserved; retry after cooldown.'
        : 'AI inference probe failed. Verify GEMINI_API_KEY and network access.',
    });
  }
}
