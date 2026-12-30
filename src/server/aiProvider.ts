import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devApiUsage, devProjects } from '../db/schema.ts';
import {
  loadLocalAiSettings,
  detectHardwareSummary,
  type AiProviderMode,
} from './hardwareConfig.ts';
import {
  checkOllamaStatus,
  ollamaChat,
  type OllamaMessage,
  type OllamaToolDef,
} from './ollamaClient.ts';
import {
  DEV_MODEL_NAME,
  runGeminiToolLoop,
  type AgentToolLoopOptions,
  type AgentToolLoopResult,
} from './geminiTools.ts';

/**
 * Unified AI Provider Abstraction
 *
 * Priority in `auto` mode:
 *   1. Local Ollama (http://localhost:11434) when reachable with an installed model — zero API keys.
 *   2. Optional managed platform inference (if injected by host runtime) — zero Founder setup.
 *   3. Honest unavailable error with actionable local Ollama setup instructions.
 */

export type ActiveAiProvider = 'ollama' | 'managed_platform' | 'unavailable';

export interface ResolvedAiProvider {
  mode: AiProviderMode;
  active: ActiveAiProvider;
  model: string;
  reason: string;
  ollamaReachable: boolean;
  managedAvailable: boolean;
}

export async function resolveActiveAiProvider(): Promise<ResolvedAiProvider> {
  const settings = loadLocalAiSettings();
  const managedAvailable = Boolean((process.env['GEMINI_API_KEY'] ?? '').trim());
  const ollama = await checkOllamaStatus();
  const ollamaUsable = ollama.reachable && Boolean(ollama.selectedModel);

  if (settings.providerMode === 'ollama') {
    return {
      mode: 'ollama',
      active: ollamaUsable ? 'ollama' : 'unavailable',
      model: ollama.selectedModel,
      reason: ollamaUsable
        ? `Using local Ollama (${ollama.selectedModel}) at ${ollama.baseUrl}. No external API key required.`
        : !ollama.reachable
          ? `Ollama is not reachable at ${ollama.baseUrl}. Start Ollama and install a model (e.g. ollama pull qwen2.5-coder:7b).`
          : `Ollama is running at ${ollama.baseUrl}, but no chat/coding model is installed yet.`,
      ollamaReachable: ollama.reachable,
      managedAvailable,
    };
  }

  if (settings.providerMode === 'managed_platform') {
    return {
      mode: 'managed_platform',
      active: managedAvailable ? 'managed_platform' : 'unavailable',
      model: DEV_MODEL_NAME,
      reason: managedAvailable
        ? `Using optional managed platform provider (${DEV_MODEL_NAME}).`
        : 'Managed platform inference is not available on this host. Switch to Local Ollama mode.',
      ollamaReachable: ollama.reachable,
      managedAvailable,
    };
  }

  // `auto` mode: prefer zero-API-key local Ollama first
  if (ollamaUsable) {
    return {
      mode: 'auto',
      active: 'ollama',
      model: ollama.selectedModel,
      reason: `Auto-selected local Ollama (${ollama.selectedModel}) at ${ollama.baseUrl}. Zero external API keys used.`,
      ollamaReachable: true,
      managedAvailable,
    };
  }

  if (managedAvailable) {
    return {
      mode: 'auto',
      active: 'managed_platform',
      model: DEV_MODEL_NAME,
      reason: `Local Ollama not detected on ${ollama.baseUrl}; using optional managed platform provider (${DEV_MODEL_NAME}).`,
      ollamaReachable: ollama.reachable,
      managedAvailable: true,
    };
  }

  return {
    mode: 'auto',
    active: 'unavailable',
    model: '',
    reason: `No local Ollama model detected on ${ollama.baseUrl} and no managed provider available. Install Ollama and run: ollama pull qwen2.5-coder:7b`,
    ollamaReachable: ollama.reachable,
    managedAvailable: false,
  };
}

/**
 * Fallback parser for local models that do not support native tool_calls.
 * Strictly validates that emitted JSON contains `{ "actions": [{ "name": string, "arguments": object }] }`.
 * Every action is still verified by toolRegistry RBAC + Zod schemas before execution.
 */
function parseStructuredActionFallback(text: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand) as {
        actions?: Array<{ name?: unknown; arguments?: unknown }>;
        tool_call?: { name?: unknown; arguments?: unknown };
      };
      const out: Array<{ name: string; arguments: Record<string, unknown> }> = [];
      if (Array.isArray(parsed.actions)) {
        for (const item of parsed.actions) {
          if (typeof item?.name === 'string' && item.arguments && typeof item.arguments === 'object' && !Array.isArray(item.arguments)) {
            out.push({ name: item.name, arguments: item.arguments as Record<string, unknown> });
          }
        }
      } else if (
        parsed.tool_call &&
        typeof parsed.tool_call.name === 'string' &&
        parsed.tool_call.arguments &&
        typeof parsed.tool_call.arguments === 'object' &&
        !Array.isArray(parsed.tool_call.arguments)
      ) {
        out.push({ name: parsed.tool_call.name, arguments: parsed.tool_call.arguments as Record<string, unknown> });
      }
      if (out.length > 0) return out;
    } catch {
      // ignore non-JSON candidate
    }
  }
  return [];
}

async function recordOllamaUsage(params: {
  companyId: number;
  devProjectId: number;
  agentName: string;
  model: string;
  operation: string;
  inputChars: number;
  outputChars: number;
  durationMs: number;
  status: 'completed' | 'failed';
  errorMessage?: string;
}) {
  await db.insert(devApiUsage).values({
    companyId: params.companyId,
    devProjectId: params.devProjectId,
    agentName: params.agentName,
    model: `ollama:${params.model}`,
    operation: params.operation,
    inputChars: params.inputChars,
    outputChars: params.outputChars,
    durationMs: params.durationMs,
    retryCount: 0,
    status: params.status,
    errorMessage: params.errorMessage ?? null,
    estimatedCostUsd: '0.000000',
  });
  await db
    .update(devProjects)
    .set({
      totalInputChars: sql`${devProjects.totalInputChars} + ${params.inputChars}`,
      totalOutputChars: sql`${devProjects.totalOutputChars} + ${params.outputChars}`,
      updatedAt: new Date(),
    })
    .where(eq(devProjects.id, params.devProjectId));
}

async function runOllamaToolLoop(
  model: string,
  options: AgentToolLoopOptions,
): Promise<AgentToolLoopResult> {
  const startedAt = Date.now();
  const maxTurns = options.maxTurns ?? 12;
  const hw = detectHardwareSummary();
  const ollamaTools: OllamaToolDef[] = options.tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const messages: OllamaMessage[] = [
    {
      role: 'system',
      content: [
        options.systemInstruction,
        '',
        'TOOL USAGE PROTOCOL:',
        'Call authorized tools to create real files, run checks, and inspect results.',
        'If native tool calls are unavailable, respond with JSON: {"actions":[{"name":"tool_name","arguments":{...}}]}',
        'When finished with all required work, reply with a concise plain-text summary (no tool calls).',
      ].join('\n'),
    },
    { role: 'user', content: options.initialPrompt },
  ];

  let finalText = '';
  let turnsExecuted = 0;
  let toolCallsExecuted = 0;
  let totalInputChars = options.systemInstruction.length + options.initialPrompt.length;
  let totalOutputChars = 0;
  let useNativeTools = true;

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
        estimatedCostUsd: 0,
      };
    }

    const turnInputChars = JSON.stringify(messages).length;
    let res: Awaited<ReturnType<typeof ollamaChat>>;
    try {
      res = await ollamaChat({
        model,
        messages,
        tools: useNativeTools ? ollamaTools : undefined,
        timeoutMs: Math.min(options.timeoutMs ?? 120_000, hw.activeProfile.maxWorkflowDurationMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Graceful downgrade if a local model does not support Ollama native `tools` parameter
      if (useNativeTools && /does not support tools|tool/i.test(msg)) {
        useNativeTools = false;
        res = await ollamaChat({
          model,
          messages,
          timeoutMs: options.timeoutMs ?? 120_000,
        });
      } else {
        await recordOllamaUsage({
          companyId: options.companyId,
          devProjectId: options.devProjectId,
          agentName: options.agentName,
          model,
          operation: `${options.operation}:t${turn}`,
          inputChars: turnInputChars,
          outputChars: 0,
          durationMs: Date.now() - startedAt,
          status: 'failed',
          errorMessage: msg.slice(0, 500),
        });
        throw err;
      }
    }

    turnsExecuted = turn;
    totalInputChars += turnInputChars;
    totalOutputChars += res.content.length;

    await recordOllamaUsage({
      companyId: options.companyId,
      devProjectId: options.devProjectId,
      agentName: options.agentName,
      model,
      operation: `${options.operation}:t${turn}`,
      inputChars: turnInputChars,
      outputChars: res.content.length,
      durationMs: res.durationMs,
      status: 'completed',
    });

    if (res.content) {
      finalText = res.content;
      if (options.onTurnText) {
        await options.onTurnText(res.content, turn);
      }
    }

    let calls = res.toolCalls;
    if (calls.length === 0 && res.content) {
      calls = parseStructuredActionFallback(res.content);
    }

    if (calls.length === 0) {
      break;
    }

    messages.push({
      role: 'assistant',
      content: res.content,
      ...(res.toolCalls.length > 0
        ? {
            tool_calls: res.toolCalls.map((c) => ({
              function: { name: c.name, arguments: c.arguments },
            })),
          }
        : {}),
    });

    for (const call of calls) {
      if (options.shouldAbort && (await options.shouldAbort())) {
        return {
          finalText,
          turnsExecuted,
          toolCallsExecuted,
          totalDurationMs: Date.now() - startedAt,
          aborted: true,
          totalInputChars,
          totalOutputChars,
          estimatedCostUsd: 0,
        };
      }

      toolCallsExecuted += 1;
      await db
        .update(devProjects)
        .set({ totalToolCalls: sql`${devProjects.totalToolCalls} + 1`, updatedAt: new Date() })
        .where(eq(devProjects.id, options.devProjectId));

      const toolResult = await options.executeTool(call.name, call.arguments);
      messages.push({
        role: useNativeTools ? 'tool' : 'user',
        content: JSON.stringify({
          tool: call.name,
          status: toolResult.status,
          ...toolResult.data,
        }).slice(0, 16000),
      });
    }
  }

  return {
    finalText,
    turnsExecuted,
    toolCallsExecuted,
    totalDurationMs: Date.now() - startedAt,
    aborted: false,
    totalInputChars,
    totalOutputChars,
    estimatedCostUsd: 0,
  };
}

export async function runUnifiedToolLoop(options: AgentToolLoopOptions): Promise<AgentToolLoopResult> {
  const resolved = await resolveActiveAiProvider();
  if (resolved.active === 'ollama') {
    return runOllamaToolLoop(resolved.model, options);
  }
  if (resolved.active === 'managed_platform') {
    return runGeminiToolLoop(options);
  }
  throw new Error(resolved.reason);
}
