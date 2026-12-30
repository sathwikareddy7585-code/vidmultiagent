import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Execution Provider Abstraction for AutoCompany
 *
 * Supported providers:
 *   - local_docker       (default when Docker daemon is available locally)
 *   - self_hosted_worker (authenticated HTTP worker running /worker/server.mjs)
 *   - external_sandbox   (optional future third-party sandbox adapter; never required)
 *
 * Security guarantee: generated code is NEVER executed on an unrestricted host shell.
 */

export type ExecutionProviderId = 'local_docker' | 'self_hosted_worker' | 'external_sandbox';

export interface ProviderStatus {
  id: ExecutionProviderId;
  label: string;
  configured: boolean;
  available: boolean;
  active: boolean;
  isolated: boolean;
  reason: string;
  setupHint: string;
  capabilities: {
    dockerCli: boolean;
    dockerDaemon: boolean;
    workerReachable: boolean;
    pythonFastApi: boolean;
    pytest: boolean;
    npmBuild: boolean;
    livePreview: boolean;
  };
}

export interface ProviderExecRequest {
  projectId: number;
  projectDir: string;
  cwdRel?: string;
  binary: string;
  args: string[];
  timeoutMs?: number;
}

export interface ProviderExecResult {
  ok: boolean;
  unavailable?: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  providerId: ExecutionProviderId | 'sandboxed_allowlist';
  errorMessage?: string;
}

export interface ExecutionProvider {
  readonly id: ExecutionProviderId;
  readonly label: string;
  checkStatus(): Promise<ProviderStatus>;
  execute(req: ProviderExecRequest): Promise<ProviderExecResult>;
}

const DOCKER_ALLOWED_BINS = new Set(['node', 'npm', 'npx', 'python3', 'pip3', 'pytest', 'git']);
const DEFAULT_DOCKER_IMAGE = (process.env['AUTOCOMPANY_SANDBOX_IMAGE'] ?? 'autocompany-execution-worker:local').trim();

function probeCommand(bin: string, args: string[], timeout = 3000): { ok: boolean; output: string } {
  try {
    const res = spawnSync(bin, args, {
      shell: false,
      timeout,
      encoding: 'utf8',
    });
    const output = (res.stdout || res.stderr || '').trim().split('\n')[0] || '';
    return { ok: res.status === 0, output };
  } catch {
    return { ok: false, output: '' };
  }
}

export function getRequestedProviderId(): ExecutionProviderId {
  const raw = (process.env['EXECUTION_PROVIDER'] ?? 'local_docker').trim().toLowerCase();
  if (raw === 'self_hosted_worker' || raw === 'external_worker') return 'self_hosted_worker';
  if (raw === 'external_sandbox') return 'external_sandbox';
  return 'local_docker';
}

export function getWorkerUrl(): string {
  return (process.env['EXECUTION_WORKER_URL'] ?? '').trim().replace(/\/+$/, '');
}

export function getWorkerToken(): string {
  return (process.env['EXECUTION_WORKER_TOKEN'] ?? '').trim();
}

export async function probeWorkerHealth(urlOverride?: string): Promise<{
  configured: boolean;
  reachable: boolean;
  statusCode?: number;
  capabilities?: Record<string, unknown>;
  error?: string;
}> {
  const baseUrl = (urlOverride ?? getWorkerUrl()).trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { configured: false, reachable: false, error: 'EXECUTION_WORKER_URL is not set.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { configured: true, reachable: false, error: 'Worker URL must use http:// or https://.' };
    }
  } catch {
    return { configured: true, reachable: false, error: 'EXECUTION_WORKER_URL is not a valid URL.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const token = getWorkerToken();
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        configured: true,
        reachable: false,
        statusCode: res.status,
        error: `Worker responded with HTTP ${res.status}.`,
      };
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      configured: true,
      reachable: body['ok'] === true,
      statusCode: res.status,
      capabilities: (body['capabilities'] as Record<string, unknown>) ?? undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { configured: true, reachable: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export const localDockerProvider: ExecutionProvider = {
  id: 'local_docker',
  label: 'Local Docker Provider',
  async checkStatus(): Promise<ProviderStatus> {
    const cli = probeCommand('docker', ['--version']);
    const daemon = cli.ok ? probeCommand('docker', ['info', '--format', '{{.ServerVersion}}']) : { ok: false, output: '' };
    const available = cli.ok && daemon.ok;
    const requested = getRequestedProviderId() === 'local_docker';

    return {
      id: 'local_docker',
      label: 'Local Docker Provider',
      configured: requested,
      available,
      active: available && requested,
      isolated: true,
      reason: available
        ? `Docker daemon reachable (${daemon.output || 'active'}).`
        : !cli.ok
          ? 'Docker CLI is not installed on this host runtime.'
          : 'Docker CLI is present, but the Docker daemon is not running.',
      setupHint: available
        ? 'Ready. Start projects using isolated containers.'
        : 'Install Docker Desktop (Windows/macOS) or Docker Engine (Linux), then run: docker compose up --build',
      capabilities: {
        dockerCli: cli.ok,
        dockerDaemon: daemon.ok,
        workerReachable: false,
        pythonFastApi: available,
        pytest: available,
        npmBuild: available,
        livePreview: available,
      },
    };
  },

  async execute(req: ProviderExecRequest): Promise<ProviderExecResult> {
    const cli = probeCommand('docker', ['--version']);
    const daemon = cli.ok ? probeCommand('docker', ['info', '--format', '{{.ServerVersion}}']) : { ok: false, output: '' };
    if (!cli.ok || !daemon.ok) {
      return {
        ok: false,
        unavailable: true,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: 0,
        providerId: 'local_docker',
        errorMessage: 'Docker is not available on this host. Run AutoCompany locally with Docker Desktop or connect the self-hosted worker.',
      };
    }

    if (!DOCKER_ALLOWED_BINS.has(req.binary)) {
      return {
        ok: false,
        unavailable: true,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: 0,
        providerId: 'local_docker',
        errorMessage: `Binary "${req.binary}" is not allowlisted for containerized execution.`,
      };
    }

    const workDirRel = (req.cwdRel ?? '.').replace(/^\/+/, '').replace(/\\/g, '/');
    const containerWorkdir = workDirRel && workDirRel !== '.' ? `/workspace/${workDirRel}` : '/workspace';
    const allowNetwork = req.binary === 'npm' || req.binary === 'pip3';
    const dockerArgs = [
      'run',
      '--rm',
      '--cpus=1.0',
      '--memory=1024m',
      '--pids-limit=256',
      '--security-opt=no-new-privileges',
      allowNetwork ? '--network=bridge' : '--network=none',
      '-v',
      `${path.resolve(req.projectDir)}:/workspace`,
      '-w',
      containerWorkdir,
      DEFAULT_DOCKER_IMAGE,
      req.binary,
      ...req.args.map(String),
    ];

    const started = Date.now();
    const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 45000, 1000), 120000);

    return new Promise<ProviderExecResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const child = spawn('docker', dockerArgs, { shell: false });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < 18000) stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 18000) stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          ok: false,
          unavailable: true,
          exitCode: null,
          stdout,
          stderr,
          timedOut,
          durationMs: Date.now() - started,
          providerId: 'local_docker',
          errorMessage: err.message,
        });
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({
          ok: !timedOut && exitCode === 0,
          exitCode,
          stdout,
          stderr,
          timedOut,
          durationMs: Date.now() - started,
          providerId: 'local_docker',
          errorMessage: timedOut ? `Container execution timed out after ${timeoutMs}ms` : undefined,
        });
      });
    });
  },
};

export const selfHostedWorkerProvider: ExecutionProvider = {
  id: 'self_hosted_worker',
  label: 'Self-Hosted Execution Worker',
  async checkStatus(): Promise<ProviderStatus> {
    const workerUrl = getWorkerUrl();
    const probe = await probeWorkerHealth(workerUrl);
    const hasToken = Boolean(getWorkerToken());
    const available = probe.configured && probe.reachable;
    const requested = getRequestedProviderId() === 'self_hosted_worker';
    const caps = probe.capabilities ?? {};

    return {
      id: 'self_hosted_worker',
      label: 'Self-Hosted Execution Worker',
      configured: probe.configured,
      available,
      active: available && (requested || !localDockerProvider.id),
      isolated: true,
      reason: available
        ? `Connected to worker at ${workerUrl}${hasToken ? ' (Bearer authenticated)' : ' (no token configured)'}.`
        : !probe.configured
          ? 'EXECUTION_WORKER_URL is not configured.'
          : `Worker at ${workerUrl} is unreachable: ${probe.error ?? 'connection failed'}.`,
      setupHint: available
        ? 'Ready for isolated FastAPI, React, npm, pytest, and live preview execution.'
        : 'Run "npm run setup:local" to generate credentials, then start the worker via "docker compose up --build" (or "node worker/server.mjs").',
      capabilities: {
        dockerCli: false,
        dockerDaemon: false,
        workerReachable: available,
        pythonFastApi: Boolean(caps['pythonHasFastApi'] ?? available),
        pytest: Boolean(caps['pythonHasPytest'] ?? available),
        npmBuild: Boolean(caps['npmAvailable'] ?? available),
        livePreview: available,
      },
    };
  },

  async execute(req: ProviderExecRequest): Promise<ProviderExecResult> {
    const workerUrl = getWorkerUrl();
    if (!workerUrl) {
      return {
        ok: false,
        unavailable: true,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: 0,
        providerId: 'self_hosted_worker',
        errorMessage: 'EXECUTION_WORKER_URL is not configured.',
      };
    }

    const token = getWorkerToken();
    const started = Date.now();
    const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 45000, 1000), 120000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs + 5000);

    try {
      const res = await fetch(`${workerUrl}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          projectId: req.projectId,
          binary: req.binary,
          args: req.args,
          cwdRel: req.cwdRel ?? '.',
          timeoutMs,
        }),
        signal: controller.signal,
      });

      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        return {
          ok: false,
          unavailable: res.status === 401 || res.status === 403 || res.status >= 500,
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: Date.now() - started,
          providerId: 'self_hosted_worker',
          errorMessage: String(body['error'] ?? `Worker returned HTTP ${res.status}`),
        };
      }

      const exitCode = typeof body['exitCode'] === 'number' ? body['exitCode'] : null;
      const timedOut = Boolean(body['timedOut']);
      return {
        ok: !timedOut && exitCode === 0,
        exitCode,
        stdout: String(body['stdout'] ?? '').slice(0, 18000),
        stderr: String(body['stderr'] ?? '').slice(0, 18000),
        timedOut,
        durationMs: typeof body['durationMs'] === 'number' ? body['durationMs'] : Date.now() - started,
        providerId: 'self_hosted_worker',
      };
    } catch (err) {
      return {
        ok: false,
        unavailable: true,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: Date.now() - started,
        providerId: 'self_hosted_worker',
        errorMessage: `Self-hosted worker request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  },
};

export const externalSandboxProvider: ExecutionProvider = {
  id: 'external_sandbox',
  label: 'Optional Third-Party Sandbox',
  async checkStatus(): Promise<ProviderStatus> {
    const configured = Boolean((process.env['EXTERNAL_SANDBOX_URL'] ?? '').trim());
    return {
      id: 'external_sandbox',
      label: 'Optional Third-Party Sandbox',
      configured,
      available: false,
      active: false,
      isolated: true,
      reason: configured
        ? 'Third-party sandbox URL is set, but no vendor adapter is enabled in local-first mode.'
        : 'Not configured (optional). Third-party services such as E2B or Daytona are NOT required.',
      setupHint: 'Leave unconfigured for zero-cost local development using Local Docker or the Self-Hosted Worker.',
      capabilities: {
        dockerCli: false,
        dockerDaemon: false,
        workerReachable: false,
        pythonFastApi: false,
        pytest: false,
        npmBuild: false,
        livePreview: false,
      },
    };
  },
  async execute(): Promise<ProviderExecResult> {
    return {
      ok: false,
      unavailable: true,
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 0,
      providerId: 'external_sandbox',
      errorMessage: 'No third-party sandbox adapter is enabled. Use local_docker or self_hosted_worker instead.',
    };
  },
};

export const ALL_EXECUTION_PROVIDERS: ExecutionProvider[] = [
  localDockerProvider,
  selfHostedWorkerProvider,
  externalSandboxProvider,
];

export async function inspectAllExecutionProviders(): Promise<{
  requestedProvider: ExecutionProviderId;
  activeProviderId: ExecutionProviderId | null;
  executionReady: boolean;
  providers: ProviderStatus[];
}> {
  const requested = getRequestedProviderId();
  const statuses = await Promise.all(ALL_EXECUTION_PROVIDERS.map((p) => p.checkStatus()));

  // Select the requested provider if available; otherwise fall back to any available isolated provider
  let active = statuses.find((s) => s.id === requested && s.available) ?? null;
  if (!active) {
    active = statuses.find((s) => s.available) ?? null;
  }

  for (const s of statuses) {
    s.active = active !== null && s.id === active.id;
  }

  return {
    requestedProvider: requested,
    activeProviderId: active ? active.id : null,
    executionReady: active !== null,
    providers: statuses,
  };
}

export function checkWorkspacePermissions(workspaceRoot?: string): {
  path: string;
  exists: boolean;
  writable: boolean;
  error?: string;
} {
  const root = path.resolve(workspaceRoot ?? process.env['WORKSPACE_ROOT'] ?? path.join(process.cwd(), 'workspace'));
  try {
    fs.mkdirSync(root, { recursive: true });
    const probeFile = path.join(root, `.perm_probe_${Date.now()}_${process.pid}`);
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    return { path: root, exists: true, writable: true };
  } catch (err) {
    return {
      path: root,
      exists: fs.existsSync(root),
      writable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
