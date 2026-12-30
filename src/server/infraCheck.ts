import { spawnSync } from 'node:child_process';
import { sql } from 'drizzle-orm';
import { GoogleGenAI } from '@google/genai';
import { db } from '../db/index.ts';
import { checkWorkspacePermissions, inspectAllExecutionProviders } from './executionProviders.ts';
import { detectExecutionCapabilities } from './executionWorker.ts';
import { getBackgroundQueueStatus } from './localQueue.ts';
import { DEV_MODEL_NAME } from './geminiTools.ts';
import {
  detectHardwareSummary,
  inferenceQueue,
  loadLocalAiSettings,
  type HardwareSummary,
  type LocalAiSettings,
} from './hardwareConfig.ts';
import { checkOllamaStatus, ollamaChat, type OllamaStatus } from './ollamaClient.ts';
import { resolveActiveAiProvider, type ResolvedAiProvider } from './aiProvider.ts';

export type ServiceHealthState = 'ready' | 'degraded' | 'unavailable' | 'optional_unconfigured';

export interface InfraCheckItem {
  key: 'ollama' | 'gemini' | 'database' | 'execution_provider' | 'docker' | 'workspace' | 'auth' | 'background_queue';
  label: string;
  status: ServiceHealthState;
  requiredForCore: boolean;
  requiredForCodeExec: boolean;
  summary: string;
  details: string[];
  resolution: string | null;
  commandHint?: string;
}

export interface InfrastructureReport {
  checkedAt: string;
  overallCoreReady: boolean;
  codeExecutionReady: boolean;
  isolatedExecutionReady: boolean;
  requestedProvider: string;
  activeProviderId: string | null;
  aiProvider: ResolvedAiProvider;
  aiSettings: LocalAiSettings;
  ollama: OllamaStatus;
  hardware: HardwareSummary;
  queueStats: { active: number; queued: number };
  checks: InfraCheckItem[];
  providers: Awaited<ReturnType<typeof inspectAllExecutionProviders>>['providers'];
  envPresence: {
    geminiApiKey: boolean;
    databaseUrlOrCloudSql: boolean;
    executionProvider: string;
    executionWorkerUrl: boolean;
    executionWorkerToken: boolean;
    jwtSecret: boolean;
    internalServiceSecret: boolean;
    redisUrl: boolean;
  };
}

export async function runInfrastructureCheck(): Promise<InfrastructureReport> {
  const settings = loadLocalAiSettings();
  const hardware = detectHardwareSummary();
  const [ollama, aiProvider, providerReport] = await Promise.all([
    checkOllamaStatus(),
    resolveActiveAiProvider(),
    inspectAllExecutionProviders(),
  ]);

  const envPresence = {
    geminiApiKey: Boolean((process.env['GEMINI_API_KEY'] ?? '').trim()),
    databaseUrlOrCloudSql: Boolean(
      (process.env['DATABASE_URL'] ?? '').trim() || (process.env['SQL_HOST'] ?? '').trim(),
    ),
    executionProvider: (process.env['EXECUTION_PROVIDER'] ?? 'local_docker').trim() || 'local_docker',
    executionWorkerUrl: Boolean((process.env['EXECUTION_WORKER_URL'] ?? '').trim()),
    executionWorkerToken: Boolean((process.env['EXECUTION_WORKER_TOKEN'] ?? '').trim()),
    jwtSecret: Boolean((process.env['JWT_SECRET'] ?? '').trim()),
    internalServiceSecret: Boolean((process.env['INTERNAL_SERVICE_SECRET'] ?? '').trim()),
    redisUrl: Boolean((process.env['REDIS_URL'] ?? '').trim()),
  };

  // 1. Local Ollama (Primary Zero-API-Key AI Provider)
  const ollamaChatModels = ollama.models.filter((m) => !m.isEmbedding);
  const ollamaCheck: InfraCheckItem = ollama.reachable && ollamaChatModels.length > 0
    ? {
        key: 'ollama',
        label: 'Local Ollama AI Engine',
        status: 'ready',
        requiredForCore: false,
        requiredForCodeExec: false,
        summary: `Connected at ${ollama.baseUrl} — ${ollamaChatModels.length} model(s) installed (active: ${ollama.selectedModel}).`,
        details: [
          'Zero external API keys, tokens, or subscriptions required.',
          `Recommended for ${hardware.activeProfile.label} (${hardware.totalMemoryGb} GB RAM): ${hardware.activeProfile.recommendedModels.join(', ')}.`,
        ],
        resolution: null,
      }
    : ollama.reachable
      ? {
          key: 'ollama',
          label: 'Local Ollama AI Engine',
          status: 'degraded',
          requiredForCore: false,
          requiredForCodeExec: false,
          summary: `Ollama is running at ${ollama.baseUrl}, but no chat/coding model is installed yet.`,
          details: [
            `Recommended for ${hardware.activeProfile.label}: ${hardware.activeProfile.recommendedModels.join(', ')}.`,
          ],
          resolution: 'Pull a local model using the download control below or run the command in your terminal.',
          commandHint: `ollama pull ${hardware.activeProfile.recommendedModels[0] ?? 'qwen2.5-coder:7b'}`,
        }
      : {
          key: 'ollama',
          label: 'Local Ollama AI Engine',
          status: 'unavailable',
          requiredForCore: false,
          requiredForCodeExec: false,
          summary: ollama.error ?? `Ollama is not reachable at ${ollama.baseUrl}.`,
          details: [
            `Binary installed on this host: ${ollama.installed ? 'yes' : 'no'}.`,
            'Note: A cloud-hosted preview cannot access localhost:11434 on your Windows PC directly — run AutoCompany locally to use local Ollama.',
          ],
          resolution: 'Install Ollama from https://ollama.com/download, start it, and pull a model.',
          commandHint: `ollama pull ${hardware.activeProfile.recommendedModels[0] ?? 'qwen2.5-coder:7b'}`,
        };

  // 2. Optional Managed Platform AI (no API key entry required from Founder)
  const geminiCheck: InfraCheckItem = envPresence.geminiApiKey
    ? {
        key: 'gemini',
        label: 'Optional Managed AI Provider',
        status: 'ready',
        requiredForCore: false,
        requiredForCodeExec: false,
        summary: `Host-managed inference available (${DEV_MODEL_NAME}). No Founder API key input required.`,
        details: [
          'Used only when local Ollama is not running (in Auto mode) or when explicitly selected.',
          'AutoCompany works completely offline with local Ollama when run on your machine.',
        ],
        resolution: null,
      }
    : {
        key: 'gemini',
        label: 'Optional Managed AI Provider',
        status: 'optional_unconfigured',
        requiredForCore: false,
        requiredForCodeExec: false,
        summary: 'Not configured (optional). Zero external API keys are required.',
        details: ['Local Ollama handles all CEO, CTO, PM, and engineering agents without external accounts.'],
        resolution: null,
      };

  // 3. Database check (real SELECT 1 ping)
  const dbStart = Date.now();
  let dbCheck: InfraCheckItem;
  try {
    await db.execute(sql`SELECT 1 AS ok`);
    const latencyMs = Date.now() - dbStart;
    const isCloudSql = Boolean((process.env['SQL_HOST'] ?? '').trim());
    dbCheck = {
      key: 'database',
      label: 'Local / Active Database',
      status: 'ready',
      requiredForCore: true,
      requiredForCodeExec: true,
      summary: `${isCloudSql ? 'PostgreSQL (active)' : 'Local database'} reachable in ${latencyMs}ms.`,
      details: [
        isCloudSql
          ? 'Existing PostgreSQL database is preserved — all companies, agents, tasks, tool logs, and dev workspaces persist here.'
          : 'Database connection succeeded.',
        'For standalone offline local setups, SQLite is configured as the zero-cloud default (DATABASE_URL=sqlite:./data/autocompany.db).',
      ],
      resolution: null,
    };
  } catch (err) {
    dbCheck = {
      key: 'database',
      label: 'Local / Active Database',
      status: 'unavailable',
      requiredForCore: true,
      requiredForCodeExec: true,
      summary: 'Database ping failed.',
      details: [err instanceof Error ? err.message : String(err)],
      resolution: 'Run scripts/setup.ps1 (Windows) or npm run setup:local to initialize local configuration.',
      commandHint: 'npm run setup:local',
    };
  }

  // 4. Execution provider & Docker check
  const localCaps = detectExecutionCapabilities(true);
  const dockerStatus = providerReport.providers.find((p) => p.id === 'local_docker');
  const workerStatus = providerReport.providers.find((p) => p.id === 'self_hosted_worker');

  const execCheck: InfraCheckItem = providerReport.executionReady
    ? {
        key: 'execution_provider',
        label: 'Built-In Execution Provider',
        status: 'ready',
        requiredForCore: false,
        requiredForCodeExec: true,
        summary: `Active isolated provider: ${providerReport.activeProviderId}.`,
        details: providerReport.providers.map((p) => `${p.label}: ${p.reason}`),
        resolution: null,
      }
    : {
        key: 'execution_provider',
        label: 'Built-In Execution Provider',
        status: localCaps.activeMode === 'sandboxed_allowlist' ? 'degraded' : 'unavailable',
        requiredForCore: false,
        requiredForCodeExec: true,
        summary:
          localCaps.activeMode === 'sandboxed_allowlist'
            ? 'No Docker daemon or worker connected; allowlisted local stdlib checks active.'
            : 'No secure execution provider available — code execution is blocked.',
        details: [
          `Requested provider: ${providerReport.requestedProvider}.`,
          ...(workerStatus ? [`Self-Hosted Worker: ${workerStatus.reason}`] : []),
          ...localCaps.limitations,
        ],
        resolution:
          'No paid sandbox is needed. Run locally with Docker Desktop using setup.ps1 or docker compose up --build.',
        commandHint: 'docker compose up --build',
      };

  const dockerCheck: InfraCheckItem = {
    key: 'docker',
    label: 'Local Docker Isolation',
    status: dockerStatus?.available ? 'ready' : 'unavailable',
    requiredForCore: false,
    requiredForCodeExec: false,
    summary: dockerStatus?.reason ?? 'Docker status unavailable.',
    details: [
      `Docker CLI: ${dockerStatus?.capabilities.dockerCli ? 'installed' : 'not found'}`,
      `Docker daemon: ${dockerStatus?.capabilities.dockerDaemon ? 'running' : 'not reachable'}`,
      'Generated applications never receive the host Docker socket and run with CPU, memory, PID, and network limits.',
    ],
    resolution: dockerStatus?.available
      ? null
      : 'Install Docker Desktop (enable WSL 2 on Windows) and start it, then run "docker compose up --build".',
    commandHint: 'docker compose up --build',
  };

  // 5. Workspace permissions
  const ws = checkWorkspacePermissions();
  const workspaceCheck: InfraCheckItem = {
    key: 'workspace',
    label: 'Project Workspace',
    status: ws.writable ? 'ready' : 'unavailable',
    requiredForCore: false,
    requiredForCodeExec: true,
    summary: ws.writable ? `Writable isolated workspace (${ws.path}).` : `Workspace is not writable (${ws.path}).`,
    details: ws.writable
      ? ['Write + delete probe succeeded. Projects stay confined to workspace/project_<id>/.']
      : [ws.error ?? 'Check filesystem permissions.'],
    resolution: ws.writable ? null : 'Ensure the process user has write permissions for workspace/.',
  };

  // 6. Internally managed security secrets (zero raw values exposed)
  const missingLocalSecrets: string[] = [];
  if (!envPresence.jwtSecret) missingLocalSecrets.push('JWT_SECRET');
  if (!envPresence.executionWorkerToken) missingLocalSecrets.push('EXECUTION_WORKER_TOKEN');
  if (!envPresence.internalServiceSecret) missingLocalSecrets.push('INTERNAL_SERVICE_SECRET');

  const authCheck: InfraCheckItem = {
    key: 'auth',
    label: 'Internal Security Secrets',
    status: missingLocalSecrets.length === 0 ? 'ready' : 'degraded',
    requiredForCore: false,
    requiredForCodeExec: false,
    summary:
      missingLocalSecrets.length === 0
        ? 'All internal CSPRNG secrets configured automatically.'
        : `Internal worker secrets will be auto-generated by setup script (${missingLocalSecrets.join(', ')}).`,
    details: [
      'No external accounts or manual API tokens required.',
      'Secrets stay strictly server-side inside gitignored .env.local and are never exposed to the frontend.',
    ],
    resolution:
      missingLocalSecrets.length === 0
        ? null
        : 'Run npm run setup:local (or scripts/setup.ps1 on Windows) to generate secure local secrets automatically.',
    commandHint: 'npm run setup:local',
  };

  // 7. Background task queue
  let queueCheck: InfraCheckItem;
  try {
    const q = await getBackgroundQueueStatus();
    queueCheck = {
      key: 'background_queue',
      label: 'Resource-Aware Queue & Persistence',
      status: 'ready',
      requiredForCore: false,
      requiredForCodeExec: false,
      summary: `Persistent DB queue active (${hardware.activeProfile.label}, max ${hardware.activeProfile.maxConcurrentInference} concurrent inference).`,
      details: [
        q.note,
        `Active workflows: ${q.activeProjects} · Pending steps: ${q.queuedSteps} · Running: ${q.runningSteps} · Failed: ${q.failedSteps}`,
      ],
      resolution: null,
    };
  } catch (err) {
    queueCheck = {
      key: 'background_queue',
      label: 'Resource-Aware Queue & Persistence',
      status: 'unavailable',
      requiredForCore: false,
      requiredForCodeExec: false,
      summary: 'Could not query persistent task queue.',
      details: [err instanceof Error ? err.message : String(err)],
      resolution: 'Ensure local database is initialized.',
    };
  }

  return {
    checkedAt: new Date().toISOString(),
    overallCoreReady: dbCheck.status === 'ready' && aiProvider.active !== 'unavailable',
    codeExecutionReady: providerReport.executionReady || localCaps.activeMode === 'sandboxed_allowlist',
    isolatedExecutionReady: providerReport.executionReady,
    requestedProvider: providerReport.requestedProvider,
    activeProviderId: providerReport.activeProviderId,
    aiProvider,
    aiSettings: settings,
    ollama,
    hardware,
    queueStats: inferenceQueue.stats(),
    checks: [ollamaCheck, dbCheck, execCheck, dockerCheck, workspaceCheck, authCheck, queueCheck, geminiCheck],
    providers: providerReport.providers,
    envPresence,
  };
}

export async function testLocalAiInference(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
}> {
  const resolved = await resolveActiveAiProvider();
  if (resolved.active === 'ollama') {
    const started = Date.now();
    try {
      const res = await ollamaChat({
        model: resolved.model,
        messages: [{ role: 'user', content: 'Reply with only the word: READY' }],
        timeoutMs: 45_000,
      });
      return {
        ok: true,
        provider: 'ollama',
        model: resolved.model,
        latencyMs: Date.now() - started,
        message: `Local Ollama responded cleanly: "${res.content.slice(0, 80)}"`,
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'ollama',
        model: resolved.model,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return {
    ok: false,
    provider: resolved.active,
    model: resolved.model,
    latencyMs: 0,
    message: resolved.active === 'managed_platform'
      ? 'Local Ollama is not connected on this host; click "Test Managed AI" instead or run AutoCompany locally with Ollama.'
      : resolved.reason,
  };
}

export async function testSecureCodeExecution(): Promise<{
  ok: boolean;
  mode: string;
  nodeOutput: string | null;
  pythonOutput: string | null;
  message: string;
}> {
  const caps = detectExecutionCapabilities(true);
  const runProbe = (bin: string, args: string[]) => {
    try {
      const res = spawnSync(bin, args, { shell: false, timeout: 4000, encoding: 'utf8' });
      return res.status === 0 ? (res.stdout || res.stderr || '').trim().split('\n')[0] || 'ok' : null;
    } catch {
      return null;
    }
  };
  const nodeOut = runProbe('node', ['-e', 'console.log("node-exec-ok")']);
  const pyOut = runProbe('python3', ['-c', 'print("python-exec-ok")']);
  const ok = Boolean(nodeOut || pyOut) && caps.activeMode !== 'unavailable';
  return {
    ok,
    mode: caps.activeMode,
    nodeOutput: nodeOut,
    pythonOutput: pyOut,
    message: ok
      ? `Allowlisted execution verified (${caps.activeMode}): node=${nodeOut ?? 'n/a'}, python3=${pyOut ?? 'n/a'}.`
      : 'Secure execution is unavailable on this host.',
  };
}

export async function testGeminiConnectivity(): Promise<{
  ok: boolean;
  model: string;
  latencyMs: number;
  rateLimited?: boolean;
  message: string;
}> {
  const apiKey = (process.env['GEMINI_API_KEY'] ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      model: DEV_MODEL_NAME,
      latencyMs: 0,
      message: 'Optional managed AI is not available on this host.',
    };
  }
  const started = Date.now();
  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const res = await ai.interactions.create({
      model: DEV_MODEL_NAME,
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'Reply with the single word: OK' }] }],
      generation_config: { thinking_level: 'minimal' },
      store: false,
      stream: false,
    });
    const text = 'output_text' in res ? String(res.output_text ?? '').trim() : '';
    return {
      ok: true,
      model: DEV_MODEL_NAME,
      latencyMs: Date.now() - started,
      message: `Connected cleanly (${text || 'response received'}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const rateLimited = msg.includes('429') || msg.includes('Rate limit') || msg.includes('RESOURCE_EXHAUSTED');
    return {
      ok: false,
      model: DEV_MODEL_NAME,
      latencyMs: Date.now() - started,
      rateLimited,
      message: msg,
    };
  }
}
