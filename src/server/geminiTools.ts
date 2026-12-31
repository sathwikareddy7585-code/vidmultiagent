import { GoogleGenAI } from '@google/genai';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devApiUsage, devProjects } from '../db/schema.ts';

import { resolveGeminiModel } from '../../api/_lib/model.js';

export const DEV_MODEL_NAME = resolveGeminiModel();
const DEFAULT_CALL_TIMEOUT_MS = 60000;
const MAX_RETRIES = 2;

// Rough indicative pricing (USD per 1M chars ~ $0.30 in / $1.20 out for Flash-class estimate)
const EST_COST_PER_CHAR_IN = 0.000000075;
const EST_COST_PER_CHAR_OUT = 0.0000003;

let cachedClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Gemini tool turn timed out after ${ms}ms (${label})`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface GeminiFunctionToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCallExecutionResult {
  status: 'ok' | 'error' | 'denied' | 'timeout' | 'unavailable';
  data: Record<string, unknown>;
}

export interface AgentToolLoopOptions {
  companyId: number;
  devProjectId: number;
  agentName: string;
  operation: string;
  systemInstruction: string;
  initialPrompt: string;
  tools: GeminiFunctionToolDeclaration[];
  executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolCallExecutionResult>;
  maxTurns?: number;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  shouldAbort?: () => Promise<boolean>;
  onTurnText?: (text: string, turn: number) => Promise<void>;
}

export interface AgentToolLoopResult {
  finalText: string;
  turnsExecuted: number;
  toolCallsExecuted: number;
  totalDurationMs: number;
  aborted: boolean;
  totalInputChars: number;
  totalOutputChars: number;
  estimatedCostUsd: number;
}

async function recordUsage(params: {
  companyId: number;
  devProjectId: number;
  agentName: string;
  operation: string;
  inputChars: number;
  outputChars: number;
  durationMs: number;
  retryCount: number;
  status: 'completed' | 'failed' | 'rate_limited';
  errorMessage?: string;
}): Promise<number> {
  const cost = params.inputChars * EST_COST_PER_CHAR_IN + params.outputChars * EST_COST_PER_CHAR_OUT;
  await db.insert(devApiUsage).values({
    companyId: params.companyId,
    devProjectId: params.devProjectId,
    agentName: params.agentName,
    model: DEV_MODEL_NAME,
    operation: params.operation,
    inputChars: params.inputChars,
    outputChars: params.outputChars,
    durationMs: params.durationMs,
    retryCount: params.retryCount,
    status: params.status,
    errorMessage: params.errorMessage ?? null,
    estimatedCostUsd: cost.toFixed(6),
  });

  await db
    .update(devProjects)
    .set({
      totalInputChars: sql`${devProjects.totalInputChars} + ${params.inputChars}`,
      totalOutputChars: sql`${devProjects.totalOutputChars} + ${params.outputChars}`,
      estimatedCostUsd: sql`${devProjects.estimatedCostUsd} + ${cost}`,
      updatedAt: new Date(),
    })
    .where(eq(devProjects.id, params.devProjectId));

  return cost;
}

/**
 * Executes a real stateless Gemini Interactions API function-calling loop (`store: false`),
 * replaying full turn history (including thought signatures & function_call/function_result pairs)
 * until the agent finishes or hits `maxTurns`.
 */
export async function runGeminiToolLoop(options: AgentToolLoopOptions): Promise<AgentToolLoopResult> {
  const ai = getClient();
  const maxTurns = options.maxTurns ?? 12;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const startedAt = Date.now();

  let history: unknown[] = [
    {
      type: 'user_input',
      content: [{ type: 'text', text: options.initialPrompt }],
    },
  ];

  let finalText = '';
  let turnsExecuted = 0;
  let toolCallsExecuted = 0;
  let totalInputChars = options.systemInstruction.length + options.initialPrompt.length;
  let totalOutputChars = 0;
  let estimatedCostUsd = 0;

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (options.shouldAbort && (await options.shouldAbort())) {
      return {
        finalText,
        turnsExecuted,
        toolCallsExecuted,
        totalDurationMs: Date.now() - startedAt,
        aborted: true,
        totalInputChars,
        totalOutputChars,
        estimatedCostUsd,
      };
    }

    const turnStarted = Date.now();
    const turnInputChars = JSON.stringify(history).length + options.systemInstruction.length;
    let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | undefined;
    let lastError: unknown;
    let retryCount = 0;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      retryCount = attempt;
      try {
        interaction = await withTimeout(
          ai.interactions.create({
            model: DEV_MODEL_NAME,
            system_instruction: options.systemInstruction,
            input: history as Parameters<typeof ai.interactions.create>[0]['input'],
            tools: options.tools as Parameters<typeof ai.interactions.create>[0]['tools'],
            generation_config: {
              thinking_level: options.thinkingLevel ?? 'low',
            },
            store: false,
            stream: false,
          }),
          timeoutMs,
          `${options.agentName}:${options.operation}:t${turn}`,
        );
        break;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isQuota = msg.includes('429') || msg.includes('Rate limit') || msg.includes('RESOURCE_EXHAUSTED');
        const isFatal =
          isQuota ||
          msg.includes('API_KEY_INVALID') ||
          msg.includes('PERMISSION_DENIED') ||
          msg.includes('401') ||
          msg.includes('403') ||
          msg.includes('400');

        if (isFatal || attempt === MAX_RETRIES) {
          await recordUsage({
            companyId: options.companyId,
            devProjectId: options.devProjectId,
            agentName: options.agentName,
            operation: `${options.operation}:t${turn}`,
            inputChars: turnInputChars,
            outputChars: 0,
            durationMs: Date.now() - turnStarted,
            retryCount,
            status: isQuota ? 'rate_limited' : 'failed',
            errorMessage: msg.slice(0, 500),
          });
          throw new Error(msg, { cause: err });
        }
        await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
      }
    }

    if (!interaction || !('steps' in interaction)) {
      throw new Error(lastError instanceof Error ? lastError.message : 'Empty or streaming Gemini interaction');
    }

    turnsExecuted = turn;
    const steps = (interaction.steps ?? []) as Array<Record<string, unknown> & { type: string }>;
    const outputText = (interaction.output_text ?? '').trim();
    const outChars = outputText.length + JSON.stringify(steps).length;
    totalInputChars += turnInputChars;
    totalOutputChars += outChars;

    estimatedCostUsd += await recordUsage({
      companyId: options.companyId,
      devProjectId: options.devProjectId,
      agentName: options.agentName,
      operation: `${options.operation}:t${turn}`,
      inputChars: turnInputChars,
      outputChars: outChars,
      durationMs: Date.now() - turnStarted,
      retryCount,
      status: 'completed',
    });

    if (outputText) {
      finalText = outputText;
      if (options.onTurnText) {
        await options.onTurnText(outputText, turn);
      }
    }

    // Collect function calls from steps
    const fnCalls = steps.filter(
      (s): s is { type: 'function_call'; id: string; name: string; arguments?: Record<string, unknown> } =>
        s.type === 'function_call' && typeof s.id === 'string' && typeof s.name === 'string',
    );

    if (fnCalls.length === 0) {
      break;
    }

    // Execute every requested tool sequentially so filesystem/state changes remain deterministic
    const resultSteps: Array<{
      type: 'function_result';
      call_id: string;
      name: string;
      result: string;
    }> = [];

    for (const call of fnCalls) {
      if (options.shouldAbort && (await options.shouldAbort())) {
        return {
          finalText,
          turnsExecuted,
          toolCallsExecuted,
          totalDurationMs: Date.now() - startedAt,
          aborted: true,
          totalInputChars,
          totalOutputChars,
          estimatedCostUsd,
        };
      }

      toolCallsExecuted += 1;
      await db
        .update(devProjects)
        .set({ totalToolCalls: sql`${devProjects.totalToolCalls} + 1`, updatedAt: new Date() })
        .where(eq(devProjects.id, options.devProjectId));

      const rawArgs =
        call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments)
          ? (call.arguments as Record<string, unknown>)
          : {};

      const toolResult = await options.executeTool(call.name, rawArgs);
      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify({
          status: toolResult.status,
          ...toolResult.data,
        }).slice(0, 28000),
      });
    }

    // Replay full step history (preserves thought signatures + tool calls + tool results)
    history = [...history, ...steps, ...resultSteps];
  }

  return {
    finalText,
    turnsExecuted,
    toolCallsExecuted,
    totalDurationMs: Date.now() - startedAt,
    aborted: false,
    totalInputChars,
    totalOutputChars,
    estimatedCostUsd,
  };
}
