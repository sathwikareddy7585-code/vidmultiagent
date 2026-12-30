import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Hardware Detection, Execution Profiles & Persistent Local AI Settings
 *
 * Automatically chooses safe concurrency, context window, and recommended
 * Ollama models based on available host memory & CPU cores.
 * Stores only non-secret user preferences inside `data/ai-settings.json`.
 */

export type ExecutionProfileId = 'low_memory' | 'balanced' | 'high_performance';
export type AiProviderMode = 'auto' | 'ollama' | 'managed_platform';

export interface ExecutionProfileConfig {
  id: ExecutionProfileId;
  label: string;
  maxConcurrentInference: number;
  maxWorkerConcurrency: number;
  contextWindow: number;
  sequentialAgents: boolean;
  maxWorkflowDurationMs: number;
  containerMemoryMb: number;
  containerCpus: number;
  recommendedModels: string[];
  description: string;
}

export interface LocalAiSettings {
  providerMode: AiProviderMode;
  ollamaBaseUrl: string;
  selectedModel: string;
  embeddingModel: string;
  executionProfile: ExecutionProfileId | 'auto';
}

export interface HardwareSummary {
  platform: string;
  arch: string;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  recommendedProfile: ExecutionProfileId;
  activeProfile: ExecutionProfileConfig;
}

export const EXECUTION_PROFILES: Record<ExecutionProfileId, ExecutionProfileConfig> = {
  low_memory: {
    id: 'low_memory',
    label: 'Low-Memory Mode',
    maxConcurrentInference: 1,
    maxWorkerConcurrency: 1,
    contextWindow: 4096,
    sequentialAgents: true,
    maxWorkflowDurationMs: 25 * 60 * 1000,
    containerMemoryMb: 768,
    containerCpus: 1.0,
    recommendedModels: ['qwen2.5-coder:3b', 'llama3.2:3b', 'gemma2:2b'],
    description: 'Reuses one local model across all agents and executes tasks sequentially to prevent RAM pressure.',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Mode',
    maxConcurrentInference: 1,
    maxWorkerConcurrency: 2,
    contextWindow: 8192,
    sequentialAgents: false,
    maxWorkflowDurationMs: 35 * 60 * 1000,
    containerMemoryMb: 1536,
    containerCpus: 1.5,
    recommendedModels: ['qwen2.5-coder:7b', 'qwen2.5:7b', 'llama3.1:8b', 'gemma2:9b'],
    description: 'Shares one local model through an inference queue while allowing parallel file/test work.',
  },
  high_performance: {
    id: 'high_performance',
    label: 'High-Performance Mode',
    maxConcurrentInference: 2,
    maxWorkerConcurrency: 3,
    contextWindow: 16384,
    sequentialAgents: false,
    maxWorkflowDurationMs: 45 * 60 * 1000,
    containerMemoryMb: 3072,
    containerCpus: 2.0,
    recommendedModels: ['qwen2.5-coder:14b', 'qwen2.5:14b', 'qwen2.5-coder:7b', 'llama3.1:8b'],
    description: 'Enables concurrent inference slots and larger context windows for 24 GB+ RAM systems.',
  },
};

const SETTINGS_DIR = path.resolve(process.cwd(), 'data');
const SETTINGS_PATH = path.join(SETTINGS_DIR, 'ai-settings.json');

function defaultOllamaUrl(): string {
  const fromEnv = (process.env['OLLAMA_BASE_URL'] ?? process.env['OLLAMA_HOST'] ?? '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return 'http://localhost:11434';
}

function defaultProviderMode(): AiProviderMode {
  const raw = (process.env['AI_PROVIDER'] ?? 'auto').trim().toLowerCase();
  if (raw === 'ollama') return 'ollama';
  if (raw === 'managed_platform' || raw === 'gemini') return 'managed_platform';
  return 'auto';
}

export function loadLocalAiSettings(): LocalAiSettings {
  const fallback: LocalAiSettings = {
    providerMode: defaultProviderMode(),
    ollamaBaseUrl: defaultOllamaUrl(),
    selectedModel: (process.env['OLLAMA_MODEL'] ?? '').trim(),
    embeddingModel: (process.env['OLLAMA_EMBED_MODEL'] ?? 'nomic-embed-text').trim(),
    executionProfile: 'auto',
  };
  try {
    if (!fs.existsSync(SETTINGS_PATH)) return fallback;
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) as Partial<LocalAiSettings>;
    return {
      providerMode:
        raw.providerMode === 'ollama' || raw.providerMode === 'managed_platform' || raw.providerMode === 'auto'
          ? raw.providerMode
          : fallback.providerMode,
      ollamaBaseUrl: typeof raw.ollamaBaseUrl === 'string' && raw.ollamaBaseUrl.trim()
        ? validateOllamaBaseUrl(raw.ollamaBaseUrl.trim())
        : fallback.ollamaBaseUrl,
      selectedModel: typeof raw.selectedModel === 'string' ? raw.selectedModel.trim() : fallback.selectedModel,
      embeddingModel: typeof raw.embeddingModel === 'string' && raw.embeddingModel.trim()
        ? raw.embeddingModel.trim()
        : fallback.embeddingModel,
      executionProfile:
        raw.executionProfile === 'low_memory' ||
        raw.executionProfile === 'balanced' ||
        raw.executionProfile === 'high_performance' ||
        raw.executionProfile === 'auto'
          ? raw.executionProfile
          : 'auto',
    };
  } catch {
    return fallback;
  }
}

export function validateOllamaBaseUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Ollama URL must use http:// or https://');
  }
  return parsed.origin;
}

export function saveLocalAiSettings(patch: Partial<LocalAiSettings>): LocalAiSettings {
  const current = loadLocalAiSettings();
  const next: LocalAiSettings = {
    ...current,
    ...(patch.providerMode ? { providerMode: patch.providerMode } : {}),
    ...(patch.ollamaBaseUrl !== undefined
      ? { ollamaBaseUrl: validateOllamaBaseUrl(patch.ollamaBaseUrl.trim()) }
      : {}),
    ...(patch.selectedModel !== undefined ? { selectedModel: patch.selectedModel.trim().slice(0, 120) } : {}),
    ...(patch.embeddingModel !== undefined ? { embeddingModel: patch.embeddingModel.trim().slice(0, 120) } : {}),
    ...(patch.executionProfile ? { executionProfile: patch.executionProfile } : {}),
  };
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function detectHardwareSummary(): HardwareSummary {
  const totalMemoryGb = Number((os.totalmem() / (1024 ** 3)).toFixed(2));
  const freeMemoryGb = Number((os.freemem() / (1024 ** 3)).toFixed(2));
  const cpuCores = os.cpus().length;
  const recommendedProfile: ExecutionProfileId =
    totalMemoryGb >= 24 ? 'high_performance' : totalMemoryGb >= 10 ? 'balanced' : 'low_memory';

  const settings = loadLocalAiSettings();
  const chosenId: ExecutionProfileId =
    settings.executionProfile === 'auto' ? recommendedProfile : settings.executionProfile;

  return {
    platform: os.platform(),
    arch: os.arch(),
    cpuCores,
    totalMemoryGb,
    freeMemoryGb,
    recommendedProfile,
    activeProfile: EXECUTION_PROFILES[chosenId],
  };
}

// ---------- Resource-Aware Inference Semaphore Queue ----------
class InferenceSemaphore {
  private active = 0;
  private waiters: Array<() => void> = [];

  async run<T>(maxConcurrent: number, fn: () => Promise<T>): Promise<T> {
    const limit = Math.max(1, maxConcurrent);
    if (this.active >= limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  stats() {
    return { active: this.active, queued: this.waiters.length };
  }
}

export const inferenceQueue = new InferenceSemaphore();
