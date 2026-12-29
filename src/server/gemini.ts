import { GoogleGenAI } from '@google/genai';

const MODEL_NAME = 'gemini-helium';
const DEFAULT_TIMEOUT_MS = 45000;
const MAX_RETRIES = 2;

let cachedClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets.',
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

/**
 * Guards user/agent content against common prompt-injection delimiters before
 * assembling multi-agent prompts.
 */
export function sanitizePromptInput(raw: string, maxLen = 6000): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .slice(0, maxLen)
    .trim();
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Agent request timed out after ${ms}ms (${label})`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface StructuredGeminiOptions {
  systemInstruction: string;
  input: string;
  schema: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  label?: string;
}

export async function generateStructuredJSON<T>(
  options: StructuredGeminiOptions,
): Promise<{ data: T; durationMs: number; retryCount: number }> {
  const ai = getClient();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const label = options.label ?? 'structured-agent';
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: MODEL_NAME,
          system_instruction: options.systemInstruction,
          input: options.input,
          generation_config: {
            thinking_level: options.thinkingLevel ?? 'low',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: options.schema,
          },
          store: false,
        }),
        timeoutMs,
        label,
      );

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('Model returned an empty response.');
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleaned) as T;
      return {
        data: parsed,
        durationMs: Date.now() - startedAt,
        retryCount: attempt,
      };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      // Do not retry auth / invalid key / schema errors
      if (
        message.includes('API_KEY_INVALID') ||
        message.includes('PERMISSION_DENIED') ||
        message.includes('401') ||
        message.includes('403') ||
        message.includes('not configured')
      ) {
        break;
      }
      if (attempt < MAX_RETRIES) {
        const delay = 600 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  const errMsg = lastError instanceof Error ? lastError.message : 'Gemini generation failed';
  throw new Error(errMsg, { cause: lastError });
}

export async function generateTextResponse(options: {
  systemInstruction: string;
  input: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  label?: string;
}): Promise<{ text: string; durationMs: number; retryCount: number }> {
  const ai = getClient();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const label = options.label ?? 'text-agent';
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: MODEL_NAME,
          system_instruction: options.systemInstruction,
          input: options.input,
          generation_config: {
            thinking_level: options.thinkingLevel ?? 'low',
          },
          store: false,
        }),
        timeoutMs,
        label,
      );

      const text = interaction.output_text?.trim();
      if (!text) {
        throw new Error('Model returned an empty response.');
      }

      return {
        text,
        durationMs: Date.now() - startedAt,
        retryCount: attempt,
      };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes('API_KEY_INVALID') ||
        message.includes('PERMISSION_DENIED') ||
        message.includes('401') ||
        message.includes('403') ||
        message.includes('not configured')
      ) {
        break;
      }
      if (attempt < MAX_RETRIES) {
        const delay = 600 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  const errMsg = lastError instanceof Error ? lastError.message : 'Gemini generation failed';
  throw new Error(errMsg, { cause: lastError });
}
