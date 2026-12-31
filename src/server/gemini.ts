import { GoogleGenAI } from '@google/genai';
import { resolveActiveAiProvider } from './aiProvider.ts';
import { generateOllamaStructuredJSON } from './ollamaClient.ts';

import { resolveGeminiModel } from '../../api/_lib/model.js';

const MODEL_NAME = resolveGeminiModel();
const DEFAULT_TIMEOUT_MS = 90000;
const MAX_RETRIES = 2;

let cachedClient: GoogleGenAI | null = null;
let quotaBlockedUntilMs = 0;
let lastQuotaMessage = '';

export class GeminiRateLimitError extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  constructor(message: string) {
    super(message);
    this.name = 'GeminiRateLimitError';
  }
}

function isRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    message.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('too_many_requests')
  );
}

function parseRetryDelayMs(message: string): number {
  let ms = 0;
  const h = message.match(/(\d+)\s*h/i);
  const m = message.match(/(\d+)\s*m/i);
  const s = message.match(/(\d+)\s*s/i);
  if (h) ms += Number(h[1]) * 3600_000;
  if (m) ms += Number(m[1]) * 60_000;
  if (s) ms += Number(s[1]) * 1000;
  // Default 60s cooldown if server omitted exact duration; clamp to max 2h
  if (ms <= 0) return 60_000;
  return Math.min(ms, 2 * 3600_000);
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

function assertQuotaAvailable(): void {
  const remaining = quotaBlockedUntilMs - Date.now();
  if (remaining > 0) {
    throw new GeminiRateLimitError(
      `Free Tier daily quota reached for ${MODEL_NAME}. Please retry in ${formatRemaining(remaining)} (all saved data and progress remain intact).`,
    );
  }
}

function recordQuotaBlock(rawMessage: string): GeminiRateLimitError {
  const delay = parseRetryDelayMs(rawMessage);
  quotaBlockedUntilMs = Date.now() + delay;
  lastQuotaMessage = `Free Tier daily quota reached for ${MODEL_NAME}. Please retry in ${formatRemaining(delay)} (all saved data and progress remain intact).`;
  return new GeminiRateLimitError(lastQuotaMessage);
}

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
  maxRetries?: number;
  label?: string;
}

export async function generateStructuredJSON<T>(
  options: StructuredGeminiOptions,
): Promise<{ data: T; durationMs: number; retryCount: number }> {
  // Prefer local Ollama when active (zero external API keys required!)
  const resolved = await resolveActiveAiProvider();
  if (resolved.active === 'ollama') {
    const out = await generateOllamaStructuredJSON<T>({
      systemInstruction: options.systemInstruction,
      input: options.input,
      schema: options.schema,
      modelOverride: resolved.model,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
    return {
      data: out.data,
      durationMs: out.durationMs,
      retryCount: out.retryCount,
    };
  }
  if (resolved.active === 'unavailable') {
    throw new Error(resolved.reason);
  }

  assertQuotaAvailable();
  const ai = getClient();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const label = options.label ?? 'structured-agent';
  const startedAt = Date.now();
  let lastError: unknown;

  const maxRetries = options.maxRetries ?? MAX_RETRIES;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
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
      if (isRateLimitMessage(message)) {
        throw recordQuotaBlock(message);
      }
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
      if (attempt < maxRetries) {
        const delay = 600 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  const errMsg = lastError instanceof Error ? lastError.message : 'Gemini generation failed';
  throw new Error(errMsg);
}

export async function generateTextResponse(options: {
  systemInstruction: string;
  input: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  label?: string;
}): Promise<{ text: string; durationMs: number; retryCount: number }> {
  assertQuotaAvailable();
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
      if (isRateLimitMessage(message)) {
        throw recordQuotaBlock(message);
      }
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
  throw new Error(errMsg);
}
