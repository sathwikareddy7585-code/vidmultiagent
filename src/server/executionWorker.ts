import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devCommandRuns, devPreviewSessions, devProjects, devTestResults } from '../db/schema.ts';
import { emitDevEvent, listWorkspaceFiles, resolveWorkspacePath } from './workspaceManager.ts';
import { getRequestedProviderId, localDockerProvider } from './executionProviders.ts';

export type ExecutionMode = 'external_worker' | 'sandboxed_allowlist' | 'unavailable';

export interface ExecutionCapabilities {
  activeMode: ExecutionMode;
  externalWorkerConfigured: boolean;
  localSandboxEnabled: boolean;
  dockerAvailable: boolean;
  nodeVersion: string | null;
  npmAvailable: boolean;
  pythonVersion: string | null;
  pythonHasPip: boolean;
  pythonHasFastApi: boolean;
  pythonHasPytest: boolean;
  gitVersion: string | null;
  limitations: string[];
}

const DEFAULT_CMD_TIMEOUT_MS = 35000;
const MAX_OUTPUT_CHARS = 18000;

let cachedCapabilities: { data: ExecutionCapabilities; checkedAt: number } | null = null;

function probeBin(bin: string, args: string[]): string | null {
  try {
    const res = spawnSync(bin, args, {
      shell: false,
      timeout: 3000,
      encoding: 'utf8',
    });
    if (res.status === 0) {
      return (res.stdout || res.stderr || '').trim().split('\n')[0] || 'available';
    }
    return null;
  } catch {
    return null;
  }
}

export function detectExecutionCapabilities(forceRefresh = false): ExecutionCapabilities {
  if (!forceRefresh && cachedCapabilities && Date.now() - cachedCapabilities.checkedAt < 60_000) {
    return cachedCapabilities.data;
  }

  const externalWorkerUrl = (process.env['EXECUTION_WORKER_URL'] ?? '').trim();
  const externalWorkerConfigured = Boolean(externalWorkerUrl);
  const localSandboxEnabled = (process.env['ENABLE_LOCAL_SANDBOX'] ?? 'true').toLowerCase() !== 'false';

  const dockerVersion = probeBin('docker', ['--version']);
  const nodeVersion = probeBin('node', ['--version']);
  const npmVersion = probeBin('npm', ['--version']);
  const pythonVersion = probeBin('python3', ['--version']);
  const gitVersion = probeBin('git', ['--version']);

  const pyCheck = (mod: string) =>
    Boolean(
      probeBin('python3', ['-c', `import ${mod}; print('ok')`]),
    );

  const pythonHasPip = pythonVersion ? pyCheck('pip') : false;
  const pythonHasFastApi = pythonVersion ? pyCheck('fastapi') : false;
  const pythonHasPytest = pythonVersion ? pyCheck('pytest') : false;
  const dockerAvailable = Boolean(dockerVersion);

  const limitations: string[] = [];
  if (!externalWorkerConfigured && !dockerAvailable) {
    limitations.push('Docker is not available on this host runtime. Configure EXECUTION_WORKER_URL to run full containerized builds and live FastAPI/React previews.');
  }
  if (!externalWorkerConfigured && pythonVersion && !pythonHasPip) {
    limitations.push('Host Python 3.11 does not have pip/FastAPI/pytest installed; only stdlib checks (py_compile, unittest, sqlite3) run locally without an external Docker worker.');
  }
  if (!externalWorkerConfigured) {
    limitations.push('Local execution runs in strict allowlisted subprocess mode (no arbitrary shell, secrets stripped, workspace-confined).');
  }

  const activeMode: ExecutionMode = externalWorkerConfigured
    ? 'external_worker'
    : localSandboxEnabled
      ? 'sandboxed_allowlist'
      : 'unavailable';

  const data: ExecutionCapabilities = {
    activeMode,
    externalWorkerConfigured,
    localSandboxEnabled,
    dockerAvailable,
    nodeVersion,
    npmAvailable: Boolean(npmVersion),
    pythonVersion,
    pythonHasPip,
    pythonHasFastApi,
    pythonHasPytest,
    gitVersion,
    limitations,
  };

  cachedCapabilities = { data, checkedAt: Date.now() };
  return data;
}

/**
 * Strips all server secrets so generated workspace code cannot access credentials.
 */
function buildSanitizedEnv(projectDir: string): NodeJS.ProcessEnv {
  const tmpDir = path.join(projectDir, '.tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return {
    PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: projectDir,
    TMPDIR: tmpDir,
    LANG: 'C.UTF-8',
    NODE_ENV: 'development',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    GIT_AUTHOR_NAME: 'AutoCompany Agent',
    GIT_AUTHOR_EMAIL: 'agent@autocompany.local',
    GIT_COMMITTER_NAME: 'AutoCompany Agent',
    GIT_COMMITTER_EMAIL: 'agent@autocompany.local',
  };
}

const ALLOWED_LOCAL_COMMANDS: Record<
  string,
  (args: string[]) => { ok: boolean; reason?: string }
> = {
  node: (args) => {
    if (args.length === 0) return { ok: false, reason: 'node requires arguments' };
    const flag = args[0];
    if (['--version', '--check', '--test'].includes(flag)) {
      return { ok: true };
    }
    if (!flag.startsWith('-') && /\.(mjs|cjs|js)$/i.test(flag)) {
      return { ok: true };
    }
    return { ok: false, reason: `node flag "${flag}" is not allowlisted` };
  },
  python3: (args) => {
    if (args.length === 0) return { ok: false, reason: 'python3 requires arguments' };
    if (args[0] === '--version') return { ok: true };
    if (args[0] === '-m' && ['py_compile', 'unittest', 'json.tool'].includes(args[1] ?? '')) {
      return { ok: true };
    }
    if (args[0] === '-m' && args[1] === 'pytest') {
      return { ok: true };
    }
    return { ok: false, reason: `python3 invocation "${args.slice(0, 2).join(' ')}" is not allowlisted in local sandbox` };
  },
  git: (args) => {
    const sub = args[0] ?? '';
    if (['init', 'status', 'diff', 'log', 'add', 'commit'].includes(sub)) {
      return { ok: true };
    }
    return { ok: false, reason: `git subcommand "${sub}" is not allowlisted` };
  },
  npm: (args) => {
    const sub = args[0] ?? '';
    if (['--version', 'install', 'ci', 'run', 'test'].includes(sub)) {
      if (sub === 'install' || sub === 'ci') {
        if (args.includes('--ignore-scripts')) return { ok: true };
        return { ok: true };
      }
      if (sub === 'run' && ['build', 'test', 'lint', 'typecheck'].includes(args[1] ?? '')) {
        return { ok: true };
      }
      if (sub === 'test' || sub === '--version') return { ok: true };
    }
    return { ok: false, reason: `npm command "${args.slice(0, 2).join(' ')}" is not allowlisted` };
  },
};

function hasUnsafeArg(arg: string): boolean {
  return arg.includes('\0') || arg.includes('..');
}

export interface ExecuteCommandInput {
  companyId: number;
  devProjectId: number;
  stepId?: number | null;
  toolCallId?: number | null;
  agentName: string;
  stageKey?: string;
  label: string;
  binary: string;
  args: string[];
  cwdRel?: string;
  timeoutMs?: number;
}

export interface ExecuteCommandOutput {
  commandRunId: number;
  executionMode: ExecutionMode;
  status: 'passed' | 'failed' | 'timeout' | 'unavailable';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

async function callExternalWorker(
  endpoint: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const baseUrl = (process.env['EXECUTION_WORKER_URL'] ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { ok: false, status: 503, body: { error: 'EXECUTION_WORKER_URL is not configured' } };
  }
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('EXECUTION_WORKER_URL must use http or https protocol');
  }
  const target = `${baseUrl}${endpoint}`;
  const token = (process.env['EXECUTION_WORKER_TOKEN'] ?? '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { raw: text.slice(0, MAX_OUTPUT_CHARS) };
    }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export async function runAllowlistedCommand(input: ExecuteCommandInput): Promise<ExecuteCommandOutput> {
  const startedAt = Date.now();
  const caps = detectExecutionCapabilities();
  const cwdRel = input.cwdRel ?? '.';
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DEFAULT_CMD_TIMEOUT_MS, 2000), 120000);
  const cleanArgs = (input.args ?? []).map((a) => String(a));

  let status: 'passed' | 'failed' | 'timeout' | 'unavailable' = 'unavailable';
  let exitCode: number | null = null;
  let stdout = '';
  let stderr = '';
  let mode: ExecutionMode = caps.activeMode;

  const { absPath: cwdAbs, projectDir } = resolveWorkspacePath(input.devProjectId, cwdRel);

  // Reject unsafe traversal args for local safety
  if (cleanArgs.some(hasUnsafeArg)) {
    status = 'failed';
    exitCode = 126;
    stderr = 'Denied: command arguments cannot contain null bytes or parent directory traversal (..).';
  } else if (caps.externalWorkerConfigured) {
    mode = 'external_worker';
    try {
      const workerRes = await callExternalWorker(
        '/execute',
        {
          projectId: input.devProjectId,
          binary: input.binary,
          args: cleanArgs,
          cwdRel,
          timeoutMs,
        },
        timeoutMs + 5000,
      );
      if (workerRes.ok) {
        exitCode = typeof workerRes.body['exitCode'] === 'number' ? workerRes.body['exitCode'] : null;
        stdout = String(workerRes.body['stdout'] ?? '').slice(0, MAX_OUTPUT_CHARS);
        stderr = String(workerRes.body['stderr'] ?? '').slice(0, MAX_OUTPUT_CHARS);
        status = workerRes.body['timedOut'] ? 'timeout' : exitCode === 0 ? 'passed' : 'failed';
      } else {
        status = 'failed';
        stderr = `External worker error (${workerRes.status}): ${JSON.stringify(workerRes.body).slice(0, 1000)}`;
      }
    } catch (err) {
      status = 'unavailable';
      stderr = `External execution worker unreachable: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else if (caps.dockerAvailable && getRequestedProviderId() === 'local_docker') {
    mode = 'external_worker';
    const dockerRes = await localDockerProvider.execute({
      projectId: input.devProjectId,
      projectDir,
      cwdRel,
      binary: input.binary,
      args: cleanArgs,
      timeoutMs,
    });
    exitCode = dockerRes.exitCode;
    stdout = dockerRes.stdout.slice(0, MAX_OUTPUT_CHARS);
    stderr = (dockerRes.stderr || dockerRes.errorMessage || '').slice(0, MAX_OUTPUT_CHARS);
    status = dockerRes.unavailable
      ? 'unavailable'
      : dockerRes.timedOut
        ? 'timeout'
        : dockerRes.ok
          ? 'passed'
          : 'failed';
  } else if (caps.localSandboxEnabled) {
    mode = 'sandboxed_allowlist';
    const validator = ALLOWED_LOCAL_COMMANDS[input.binary];
    if (!validator) {
      status = 'unavailable';
      stderr = `Binary "${input.binary}" is not allowed in local sandbox mode. Configure EXECUTION_WORKER_URL for containerized execution.`;
    } else {
      const check = validator(cleanArgs);
      if (!check.ok) {
        status = 'unavailable';
        stderr = check.reason ?? 'Command not permitted in local sandbox mode.';
      } else if (input.binary === 'python3' && cleanArgs[1] === 'pytest' && !caps.pythonHasPytest) {
        status = 'unavailable';
        stderr = 'pytest is not installed on this container runtime. Configure EXECUTION_WORKER_URL with the provided Docker worker or use python3 -m unittest for stdlib tests.';
      } else {
        const result = await new Promise<{
          exitCode: number | null;
          stdout: string;
          stderr: string;
          timedOut: boolean;
        }>((resolve) => {
          let outBuf = '';
          let errBuf = '';
          let timedOut = false;

          const child = spawn(input.binary, cleanArgs, {
            cwd: fs.existsSync(cwdAbs) ? cwdAbs : projectDir,
            shell: false,
            env: buildSanitizedEnv(projectDir),
          });

          const timer = setTimeout(() => {
            timedOut = true;
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }, timeoutMs);

          child.stdout.on('data', (chunk) => {
            if (outBuf.length < MAX_OUTPUT_CHARS) {
              outBuf += chunk.toString('utf8');
            }
          });
          child.stderr.on('data', (chunk) => {
            if (errBuf.length < MAX_OUTPUT_CHARS) {
              errBuf += chunk.toString('utf8');
            }
          });

          child.on('error', (err) => {
            clearTimeout(timer);
            resolve({
              exitCode: 127,
              stdout: outBuf.slice(0, MAX_OUTPUT_CHARS),
              stderr: (errBuf + '\n' + err.message).trim().slice(0, MAX_OUTPUT_CHARS),
              timedOut,
            });
          });

          child.on('close', (code) => {
            clearTimeout(timer);
            resolve({
              exitCode: code,
              stdout: outBuf.slice(0, MAX_OUTPUT_CHARS),
              stderr: errBuf.slice(0, MAX_OUTPUT_CHARS),
              timedOut,
            });
          });
        });

        exitCode = result.exitCode;
        stdout = result.stdout;
        stderr = result.stderr;
        status = result.timedOut ? 'timeout' : exitCode === 0 ? 'passed' : 'failed';
      }
    }
  } else {
    mode = 'unavailable';
    stderr = 'Execution is disabled (ENABLE_LOCAL_SANDBOX=false and EXECUTION_WORKER_URL not configured).';
  }

  const durationMs = Date.now() - startedAt;

  const [row] = await db
    .insert(devCommandRuns)
    .values({
      devProjectId: input.devProjectId,
      stepId: input.stepId ?? null,
      toolCallId: input.toolCallId ?? null,
      agentName: input.agentName,
      commandLabel: input.label.slice(0, 200),
      binary: input.binary,
      argsJson: cleanArgs,
      cwdRel,
      executionMode: mode,
      exitCode,
      stdout,
      stderr,
      durationMs,
      status,
    })
    .returning();

  await emitDevEvent({
    companyId: input.companyId,
    devProjectId: input.devProjectId,
    eventType: 'command',
    agentName: input.agentName,
    stageKey: input.stageKey,
    summary: `$ ${input.binary} ${cleanArgs.join(' ')} → ${status}${exitCode !== null ? ` (exit ${exitCode})` : ''}`,
    payload: {
      commandRunId: row.id,
      status,
      exitCode,
      executionMode: mode,
      durationMs,
      stderrPreview: stderr.slice(0, 300),
    },
  });

  return {
    commandRunId: row.id,
    executionMode: mode,
    status,
    exitCode,
    stdout,
    stderr,
    durationMs,
  };
}

export async function recordTestResult(params: {
  devProjectId: number;
  stepId?: number | null;
  commandRunId?: number | null;
  runType: 'unit' | 'integration' | 'build' | 'health' | 'security_scan' | 'syntax';
  suiteName: string;
  status: 'passed' | 'failed' | 'not_run' | 'unavailable';
  passedCount?: number;
  failedCount?: number;
  output: string;
  companyId: number;
  agentName: string;
  stageKey?: string;
}) {
  const [row] = await db
    .insert(devTestResults)
    .values({
      devProjectId: params.devProjectId,
      stepId: params.stepId ?? null,
      commandRunId: params.commandRunId ?? null,
      runType: params.runType,
      suiteName: params.suiteName,
      status: params.status,
      passedCount: params.passedCount ?? (params.status === 'passed' ? 1 : 0),
      failedCount: params.failedCount ?? (params.status === 'failed' ? 1 : 0),
      output: params.output.slice(0, MAX_OUTPUT_CHARS),
    })
    .returning();

  await emitDevEvent({
    companyId: params.companyId,
    devProjectId: params.devProjectId,
    eventType: params.runType === 'build' ? 'build' : 'test',
    agentName: params.agentName,
    stageKey: params.stageKey,
    summary: `[${params.runType}] ${params.suiteName}: ${params.status.toUpperCase()} (${row.passedCount} passed, ${row.failedCount} failed)`,
    payload: { testResultId: row.id, runType: params.runType, status: params.status },
  });

  return row;
}

/**
 * Real static security scan over actual workspace source files.
 */
export function runStaticSecurityScan(devProjectId: number): {
  status: 'passed' | 'failed';
  findings: Array<{ relPath: string; line: number; severity: 'high' | 'medium' | 'low'; rule: string; snippet: string }>;
  scannedFiles: number;
} {
  const files = listWorkspaceFiles(devProjectId, '.', false).filter((f) => !f.isDir);
  const rules: Array<{ id: string; severity: 'high' | 'medium' | 'low'; pattern: RegExp }> = [
    { id: 'Hardcoded API key or secret token', severity: 'high', pattern: /(AIza[0-9A-Za-z\-_]{20,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,})/ },
    { id: 'Shell execution enabled (shell=True / shell: true)', severity: 'high', pattern: /(shell\s*=\s*True|shell\s*:\s*true)/ },
    { id: 'Dynamic eval/exec usage', severity: 'medium', pattern: /\b(eval\s*\(|new\s+Function\s*\()/ },
    { id: 'Potential raw HTML injection', severity: 'medium', pattern: /(dangerouslySetInnerHTML|\.innerHTML\s*=)/ },
    { id: 'Wildcard CORS with credentials risk', severity: 'low', pattern: /(allow_origins\s*=\s*\[\s*["']\*["']\s*\]|Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*['"])/ },
    { id: 'Hardcoded SQLite/DB password literal', severity: 'medium', pattern: /(password|secret_key)\s*[:=]\s*["'][^"']{6,}["']/i },
  ];

  const findings: Array<{ relPath: string; line: number; severity: 'high' | 'medium' | 'low'; rule: string; snippet: string }> = [];
  let scannedFiles = 0;

  for (const f of files) {
    if (!/\.(py|ts|tsx|js|jsx|mjs|cjs|yml|yaml|json|env|sql)$/i.test(f.relPath)) continue;
    if (f.relPath === '.env.example') continue;
    if (f.sizeBytes > 256 * 1024) continue;
    scannedFiles += 1;
    try {
      const { absPath } = resolveWorkspacePath(devProjectId, f.relPath);
      const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('#') || line.trim().startsWith('//')) continue;
        for (const r of rules) {
          if (r.pattern.test(line)) {
            findings.push({
              relPath: f.relPath,
              line: i + 1,
              severity: r.severity,
              rule: r.id,
              snippet: line.trim().slice(0, 140),
            });
          }
        }
      }
    } catch {
      // ignore unreadable
    }
  }

  const hasHigh = findings.some((x) => x.severity === 'high');
  return {
    status: hasHigh ? 'failed' : 'passed',
    findings: findings.slice(0, 50),
    scannedFiles,
  };
}

export async function runProjectGitDiff(companyId: number, devProjectId: number, agentName = 'system') {
  const { projectDir } = resolveWorkspacePath(devProjectId, '.');
  if (!fs.existsSync(path.join(projectDir, '.git'))) {
    await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName,
      label: 'Initialize workspace git repo',
      binary: 'git',
      args: ['init'],
    });
  }
  const statusRes = await runAllowlistedCommand({
    companyId,
    devProjectId,
    agentName,
    label: 'Check git status',
    binary: 'git',
    args: ['status', '--short'],
  });
  const diffRes = await runAllowlistedCommand({
    companyId,
    devProjectId,
    agentName,
    label: 'Check git diff',
    binary: 'git',
    args: ['diff'],
  });
  return {
    statusOutput: statusRes.stdout || '(clean)',
    diffOutput: diffRes.stdout || '(no unstaged diff)',
    executionMode: diffRes.executionMode,
  };
}

export async function startPreviewSession(companyId: number, devProjectId: number, agentName = 'DevOps Agent') {
  const caps = detectExecutionCapabilities();
  if (!caps.externalWorkerConfigured) {
    const msg =
      'Live multi-service preview hosting requires an external Docker execution worker (set EXECUTION_WORKER_URL and EXECUTION_WORKER_TOKEN). Start the included /worker/docker-compose.yml on a Docker host to enable real FastAPI/React container previews.';
    const [session] = await db
      .insert(devPreviewSessions)
      .values({
        devProjectId,
        status: 'unavailable',
        executionMode: 'unavailable',
        lastHealthStatus: 'unavailable',
        logs: msg,
      })
      .returning();

    await db
      .update(devProjects)
      .set({ previewStatus: 'unavailable', healthStatus: 'unavailable', updatedAt: new Date() })
      .where(eq(devProjects.id, devProjectId));

    await emitDevEvent({
      companyId,
      devProjectId,
      eventType: 'preview',
      agentName,
      stageKey: 'devops',
      summary: 'Preview unavailable on host runtime (external Docker worker not configured).',
      payload: { status: 'unavailable' },
    });
    return session;
  }

  try {
    const res = await callExternalWorker('/preview/start', { projectId: devProjectId }, 60000);
    const running = res.ok && Boolean(res.body['previewUrl']);
    const [session] = await db
      .insert(devPreviewSessions)
      .values({
        devProjectId,
        status: running ? 'running' : 'failed',
        executionMode: 'external_worker',
        previewUrl: running ? String(res.body['previewUrl']) : null,
        healthEndpoint: res.body['healthEndpoint'] ? String(res.body['healthEndpoint']) : null,
        backendPort: typeof res.body['backendPort'] === 'number' ? res.body['backendPort'] : null,
        frontendPort: typeof res.body['frontendPort'] === 'number' ? res.body['frontendPort'] : null,
        containerOrPid: res.body['containerId'] ? String(res.body['containerId']) : null,
        lastHealthStatus: running ? 'unknown' : 'unhealthy',
        logs: String(res.body['logs'] ?? res.body['error'] ?? '').slice(0, MAX_OUTPUT_CHARS),
      })
      .returning();

    await db
      .update(devProjects)
      .set({
        previewStatus: session.status,
        previewUrl: session.previewUrl,
        updatedAt: new Date(),
      })
      .where(eq(devProjects.id, devProjectId));

    await emitDevEvent({
      companyId,
      devProjectId,
      eventType: 'preview',
      agentName,
      stageKey: 'devops',
      summary: running
        ? `Preview started at ${session.previewUrl}`
        : `Preview failed to start: ${session.logs?.slice(0, 120)}`,
      payload: { status: session.status, previewUrl: session.previewUrl },
    });

    return session;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const [session] = await db
      .insert(devPreviewSessions)
      .values({
        devProjectId,
        status: 'failed',
        executionMode: 'external_worker',
        lastHealthStatus: 'unhealthy',
        logs: msg,
      })
      .returning();
    await db
      .update(devProjects)
      .set({ previewStatus: 'failed', healthStatus: 'unhealthy', updatedAt: new Date() })
      .where(eq(devProjects.id, devProjectId));
    return session;
  }
}

export async function stopPreviewSession(companyId: number, devProjectId: number, agentName = 'DevOps Agent') {
  const caps = detectExecutionCapabilities();
  if (caps.externalWorkerConfigured) {
    await callExternalWorker('/preview/stop', { projectId: devProjectId }, 15000).catch(() => null);
  }
  const [session] = await db
    .select()
    .from(devPreviewSessions)
    .where(eq(devPreviewSessions.devProjectId, devProjectId))
    .orderBy(desc(devPreviewSessions.createdAt))
    .limit(1);

  if (session) {
    const [updated] = await db
      .update(devPreviewSessions)
      .set({ status: 'stopped', updatedAt: new Date() })
      .where(eq(devPreviewSessions.id, session.id))
      .returning();
    await db
      .update(devProjects)
      .set({ previewStatus: 'stopped', updatedAt: new Date() })
      .where(eq(devProjects.id, devProjectId));
    await emitDevEvent({
      companyId,
      devProjectId,
      eventType: 'preview',
      agentName,
      stageKey: 'devops',
      summary: 'Preview session stopped.',
    });
    return updated;
  }
  return null;
}

export async function checkPreviewHealth(companyId: number, devProjectId: number, agentName = 'DevOps Agent') {
  const caps = detectExecutionCapabilities();
  if (!caps.externalWorkerConfigured) {
    return {
      status: 'unavailable' as const,
      details: 'No external execution worker configured (EXECUTION_WORKER_URL unset).',
    };
  }
  const res = await callExternalWorker('/preview/health', { projectId: devProjectId }, 10000);
  const healthy = res.ok && res.body['healthy'] === true;
  await db
    .update(devProjects)
    .set({ healthStatus: healthy ? 'healthy' : 'unhealthy', updatedAt: new Date() })
    .where(eq(devProjects.id, devProjectId));
  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'preview',
    agentName,
    stageKey: 'devops',
    summary: `Health check: ${healthy ? 'HEALTHY' : 'UNHEALTHY'}`,
    payload: res.body,
  });
  return {
    status: healthy ? ('healthy' as const) : ('unhealthy' as const),
    details: JSON.stringify(res.body).slice(0, 600),
  };
}
