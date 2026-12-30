import { spawnSync } from 'node:child_process';
import {
  detectHardwareSummary,
  inferenceQueue,
  loadLocalAiSettings,
  validateOllamaBaseUrl,
} from './hardwareConfig.ts';

/**
 * Local Ollama Inference Client (Zero External API Keys)
 *
 * Connects directly to the user's local Ollama instance (default http://localhost:11434).
 * Supports:
 *  - Installation & live health checks
 *  - Dynamic model discovery (/api/tags)
 *  - Optional authorized model pull (/api/pull)
 *  - Chat completion & streaming (/api/chat)
 *  - Structured JSON outputs (format: json)
 *  - Native tool calling + validated structured action fallback
 *  - Local semantic embeddings (/api/embeddings)
 */

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  sizeGb: number;
  modifiedAt: string;
  parameterSize?: string;
  family?: string;
  supportsCoding: boolean;
  isEmbedding: boolean;
}

export interface OllamaStatus {
  installed: boolean;
  reachable: boolean;
  baseUrl: string;
  version: string | null;
  models: OllamaModelInfo[];
  selectedModel: string;
  recommendedModels: string[];
  error: string | null;
}

export interface OllamaToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{
    function: {
      name: string;
      arguments: Record<string, unknown> | string;
    };
  }>;
}

const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]{2,120}$/;

function probeOllamaBinary(): { installed: boolean; version: string | null } {
  try {
    const res = spawnSync('ollama', ['--version'], {
      shell: false,
      timeout: 2500,
      encoding: 'utf8',
    });
    if (res.status === 0) {
      const line = (res.stdout || res.stderr || '').trim().split('\n')[0] || 'installed';
      return { installed: true, version: line };
    }
    return { installed: false, version: null };
  } catch {
    return { installed: false, version: null };
  }
}

export async function checkOllamaStatus(urlOverride?: string): Promise<OllamaStatus> {
  const settings = loadLocalAiSettings();
  const baseUrl = validateOllamaBaseUrl(urlOverride ?? settings.ollamaBaseUrl);
  const hw = detectHardwareSummary();
  const bin = probeOllamaBinary();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    if (!res.ok) {
      return {
        installed: bin.installed,
        reachable: false,
        baseUrl,
        version: bin.version,
        models: [],
        selectedModel: settings.selectedModel,
        recommendedModels: hw.activeProfile.recommendedModels,
        error: `Ollama responded with HTTP ${res.status}.`,
      };
    }

    const body = (await res.json().catch(() => ({}))) as {
      models?: Array<{
        name?: string;
        size?: number;
        modified_at?: string;
        details?: { parameter_size?: string; family?: string };
      }>;
    };

    const models: OllamaModelInfo[] = (body.models ?? [])
      .filter((m) => typeof m.name === 'string' && m.name.length > 0)
      .map((m) => {
        const name = String(m.name);
        const lower = name.toLowerCase();
        const sizeBytes = Number(m.size ?? 0);
        return {
          name,
          sizeBytes,
          sizeGb: Number((sizeBytes / (1024 ** 3)).toFixed(2)),
          modifiedAt: String(m.modified_at ?? ''),
          parameterSize: m.details?.parameter_size,
          family: m.details?.family,
          supportsCoding: /coder|code|qwen|deepseek|llama|mistral|gemma/i.test(lower),
          isEmbedding: /embed|bge|minilm|nomic/i.test(lower),
        };
      });

    const usable = models.filter((m) => !m.isEmbedding);
    const activeSelected =
      usable.some((m) => m.name === settings.selectedModel)
        ? settings.selectedModel
        : usable[0]?.name ?? '';

    return {
      installed: bin.installed || true,
      reachable: true,
      baseUrl,
      version: bin.version,
      models,
      selectedModel: activeSelected,
      recommendedModels: hw.activeProfile.recommendedModels,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      installed: bin.installed,
      reachable: false,
      baseUrl,
      version: bin.version,
      models: [],
      selectedModel: settings.selectedModel,
      recommendedModels: hw.activeProfile.recommendedModels,
      error: msg.includes('abort')
        ? `Timed out connecting to Ollama at ${baseUrl}. Ensure Ollama is running.`
        : `Cannot reach Ollama at ${baseUrl}: ${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pullOllamaModel(modelName: string): Promise<{ ok: boolean; model: string; status: string }> {
  const clean = modelName.trim();
  if (!MODEL_NAME_PATTERN.test(clean)) {
    throw new Error('Invalid Ollama model identifier.');
  }
  const settings = loadLocalAiSettings();
  const baseUrl = validateOllamaBaseUrl(settings.ollamaBaseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
  try {
    const res = await fetch(`${baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: clean, stream: false }),
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as { status?: string; error?: string };
    if (!res.ok) {
      throw new Error(body.error || `Ollama pull failed (HTTP ${res.status})`);
    }
    return { ok: true, model: clean, status: body.status || 'success' };
  } finally {
    clearTimeout(timer);
  }
}

export async function ollamaChat(params: {
  model: string;
  messages: OllamaMessage[];
  tools?: OllamaToolDef[];
  formatJson?: boolean;
  timeoutMs?: number;
  baseUrl?: string;
}): Promise<{
  content: string;
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>;
  durationMs: number;
  model: string;
}> {
  const settings = loadLocalAiSettings();
  const hw = detectHardwareSummary();
  const baseUrl = validateOllamaBaseUrl(params.baseUrl ?? settings.ollamaBaseUrl);
  const timeoutMs = params.timeoutMs ?? 90_000;

  return inferenceQueue.run(hw.activeProfile.maxConcurrentInference, async () => {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload: Record<string, unknown> = {
        model: params.model,
        messages: params.messages,
        stream: false,
        options: {
          num_ctx: hw.activeProfile.contextWindow,
          temperature: 0.2,
        },
      };
      if (params.formatJson) payload['format'] = 'json';
      if (params.tools && params.tools.length > 0) payload['tools'] = params.tools;

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Ollama /api/chat failed (HTTP ${res.status}): ${text.slice(0, 400)}`);
      }

      const json = (await res.json()) as {
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> | string } }>;
        };
      };

      const content = String(json.message?.content ?? '').trim();
      const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
      for (const tc of json.message?.tool_calls ?? []) {
        const name = tc.function?.name;
        if (!name || typeof name !== 'string') continue;
        let parsedArgs: Record<string, unknown> = {};
        if (typeof tc.function?.arguments === 'string') {
          try {
            const obj = JSON.parse(tc.function.arguments);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsedArgs = obj as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }
        } else if (tc.function?.arguments && typeof tc.function.arguments === 'object') {
          parsedArgs = tc.function.arguments;
        }
        toolCalls.push({ name, arguments: parsedArgs });
      }

      return {
        content,
        toolCalls,
        durationMs: Date.now() - started,
        model: params.model,
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

export async function generateOllamaStructuredJSON<T>(params: {
  systemInstruction: string;
  input: string;
  schema: Record<string, unknown>;
  modelOverride?: string;
  timeoutMs?: number;
}): Promise<{ data: T; durationMs: number; retryCount: number; model: string }> {
  const status = await checkOllamaStatus();
  if (!status.reachable) {
    throw new Error(status.error || 'Local Ollama service is unreachable.');
  }
  const model = params.modelOverride || status.selectedModel;
  if (!model) {
    throw new Error('No Ollama model is installed. Pull a model (e.g., ollama pull qwen2.5-coder:7b).');
  }

  const systemPrompt = [
    params.systemInstruction,
    'Respond ONLY with a single valid JSON object matching this JSON Schema (no markdown fences, no commentary):',
    JSON.stringify(params.schema),
  ].join('\n\n');

  let lastError: unknown;
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      const res = await ollamaChat({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: params.input },
        ],
        formatJson: true,
        timeoutMs: params.timeoutMs ?? 90_000,
      });

      const cleaned = res.content
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as T;
      return { data: parsed, durationMs: res.durationMs, retryCount: attempt, model };
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(lastError instanceof Error ? lastError.message : 'Ollama structured JSON generation failed.');
}

/**
 * Local semantic embeddings via Ollama (zero external embedding APIs or vector SaaS).
 */
export async function generateLocalEmbedding(text: string): Promise<{
  ok: boolean;
  model: string;
  embedding: number[];
  error?: string;
}> {
  const settings = loadLocalAiSettings();
  const baseUrl = validateOllamaBaseUrl(settings.ollamaBaseUrl);
  const model = settings.embeddingModel || 'nomic-embed-text';
  try {
    const res = await fetch(`${baseUrl}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: text.slice(0, 4000) }),
    });
    if (!res.ok) {
      return { ok: false, model, embedding: [], error: `HTTP ${res.status}` };
    }
    const body = (await res.json()) as { embedding?: number[] };
    return {
      ok: Array.isArray(body.embedding) && body.embedding.length > 0,
      model,
      embedding: body.embedding ?? [],
    };
  } catch (err) {
    return { ok: false, model, embedding: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
