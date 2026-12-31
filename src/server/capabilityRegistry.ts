import fs from 'fs';
import path from 'path';
import { getPublicMeta } from '../../api/_lib/http.js';
import { detectExecutionCapabilities } from './executionWorker.ts';
import { generateStructuredJSON } from './gemini.ts';
import { resolveActiveAiProvider } from './aiProvider.ts';
import { DEV_MODEL_NAME } from './geminiTools.ts';

export type CapabilityStatus = 'available' | 'limited' | 'unavailable';

export interface CapabilityEntry {
  key: string;
  label: string;
  category: 'supabase' | 'ai' | 'runtime' | 'validation' | 'preview';
  status: CapabilityStatus;
  details: string;
}

export interface CapabilityRegistryReport {
  checkedAt: string;
  modelName: string;
  supabaseConfigured: boolean;
  supabaseProjectRef: string;
  capabilities: CapabilityEntry[];
  limitations: string[];
  lastProbe: {
    ran: boolean;
    ok: boolean;
    durationMs?: number;
    sample?: string;
    error?: string;
    checkedAt?: string;
  };
}

let lastProbeResult: CapabilityRegistryReport['lastProbe'] = { ran: false, ok: false };

export async function runLiveNativeAiProbe(): Promise<CapabilityRegistryReport['lastProbe']> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  try {
    const out = await generateStructuredJSON<{ status: string; modelAck: string }>({
      label: 'phase4_capability_probe',
      thinkingLevel: 'minimal',
      timeoutMs: 90_000,
      maxRetries: 0,
      systemInstruction: 'Respond concisely confirming structured JSON inference is operational.',
      input: 'Return JSON acknowledging AutoCompany Phase 4 readiness.',
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          modelAck: { type: 'string' },
        },
        required: ['status', 'modelAck'],
      },
    });
    lastProbeResult = {
      ran: true,
      ok: true,
      durationMs: Date.now() - startedAt,
      sample: `${out.data.status}: ${out.data.modelAck}`.slice(0, 160),
      checkedAt,
    };
    return lastProbeResult;
  } catch (err) {
    lastProbeResult = {
      ran: true,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
    return lastProbeResult;
  }
}

export async function buildCapabilityRegistry(): Promise<CapabilityRegistryReport> {
  const checkedAt = new Date().toISOString();
  const execCaps = detectExecutionCapabilities();
  const aiResolved = await resolveActiveAiProvider();
  const meta = getPublicMeta();
  const hasGeminiKey = meta.aiConfigured;
  const workspaceDir = path.resolve(process.cwd(), 'workspace');
  let workspaceWritable = false;
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
    const probeFile = path.join(workspaceDir, '.write_probe');
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    workspaceWritable = true;
  } catch {
    workspaceWritable = false;
  }

  const capabilities: CapabilityEntry[] = [
    {
      key: 'supabase_auth',
      label: 'Supabase Anonymous Auth & Optional Linking',
      category: 'supabase',
      status: meta.supabaseConfigured ? 'available' : 'unavailable',
      details: meta.supabaseConfigured
        ? `Supabase project "${meta.supabaseProjectRef || 'configured'}" with persistent anonymous sessions and optional email/Google linking.`
        : 'Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in environment variables.',
    },
    {
      key: 'supabase_postgres',
      label: 'Supabase PostgreSQL + Row Level Security',
      category: 'supabase',
      status: meta.supabaseConfigured ? 'available' : 'unavailable',
      details: meta.supabaseConfigured
        ? 'Normalized relational schema with foreign keys, indexes, updated_at triggers, and strict auth.uid() RLS.'
        : 'Awaiting Supabase URL and publishable key.',
    },
    {
      key: 'supabase_realtime',
      label: 'Supabase Realtime Subscriptions',
      category: 'supabase',
      status: meta.supabaseConfigured ? 'available' : 'unavailable',
      details: 'Live dashboard sync via postgres_changes channels (supabase_realtime publication).',
    },
    {
      key: 'managed_gemini',
      label: 'Server-Side Gemini Runtime',
      category: 'ai',
      status: hasGeminiKey && aiResolved.active !== 'unavailable' ? 'available' : 'unavailable',
      details: hasGeminiKey
        ? `Active provider: ${aiResolved.active} (${aiResolved.model || DEV_MODEL_NAME}). API key stays server-side.`
        : aiResolved.reason,
    },
    {
      key: 'structured_json',
      label: 'Structured JSON Schema Output',
      category: 'ai',
      status: hasGeminiKey ? 'available' : 'unavailable',
      details: 'Supported natively via @google/genai Interactions API response_format schema enforcement.',
    },
    {
      key: 'function_calling',
      label: 'Function / Tool Calling',
      category: 'ai',
      status: hasGeminiKey ? 'available' : 'unavailable',
      details: 'Supported via Interactions API function declarations and validated server-side Action Requests.',
    },
    {
      key: 'workspace_fs',
      label: 'Isolated Project Workspace File Ops',
      category: 'runtime',
      status: workspaceWritable ? 'available' : 'unavailable',
      details: workspaceWritable
        ? 'Path-traversal/symlink-guarded workspace creation, versioning, editing, diff, and ZIP export are operational.'
        : 'Workspace directory is not writable.',
    },
    {
      key: 'static_validation',
      label: 'Native Syntax, Unit Test & Security Validation',
      category: 'validation',
      status: execCaps.nodeVersion || execCaps.pythonVersion ? 'available' : 'unavailable',
      details: [
        execCaps.nodeVersion ? `Node ${execCaps.nodeVersion} (--check, --test)` : 'Node unavailable',
        execCaps.pythonVersion ? `${execCaps.pythonVersion} (py_compile, unittest)` : 'Python unavailable',
        execCaps.gitVersion ? execCaps.gitVersion : 'git unavailable',
        'Static secret/injection scanner active',
      ].join(' · '),
    },
    {
      key: 'nested_build_preview',
      label: 'Nested Generated App Live Preview (Docker / FastAPI / pip)',
      category: 'preview',
      status: execCaps.externalWorkerConfigured ? 'available' : 'unavailable',
      details: execCaps.externalWorkerConfigured
        ? 'External Docker execution worker configured.'
        : 'Single-app cloud container has no Docker, pip, FastAPI, or pytest. Download generated ZIP to run full nested apps locally.',
    },
    {
      key: 'background_workers',
      label: 'Persistent Background Queue Workers',
      category: 'runtime',
      status: meta.serviceRoleConfigured ? 'available' : 'limited',
      details: meta.serviceRoleConfigured
        ? 'SUPABASE_SERVICE_ROLE_KEY present for worker/worker.ts and claim_next_workflow_step RPC.'
        : 'Runs via active-session checkpointed steps. Deploy worker/worker.ts with SUPABASE_SERVICE_ROLE_KEY for unattended execution.',
    },
  ];

  const limitations = [
    'Unattended background workers require deploying worker/worker.ts with SUPABASE_SERVICE_ROLE_KEY.',
    'Single-app cloud preview cannot host separately generated nested applications as live sub-URLs; export ZIP to run locally.',
    'No Docker daemon, pip, FastAPI, or pytest inside this container; Python stdlib checks and Node checks execute natively.',
    `Free Tier daily Gemini quota applies (~20 req/day on ${DEV_MODEL_NAME}); workflows pause cleanly with saved checkpoints when rate-limited.`,
  ];

  return {
    checkedAt,
    modelName: aiResolved.model || DEV_MODEL_NAME,
    supabaseConfigured: meta.supabaseConfigured,
    supabaseProjectRef: meta.supabaseProjectRef,
    capabilities,
    limitations,
    lastProbe: lastProbeResult,
  };
}
