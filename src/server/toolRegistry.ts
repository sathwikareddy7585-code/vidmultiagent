import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { approvals, devPreviewSessions, devToolCalls } from '../db/schema.ts';
import type { GeminiFunctionToolDeclaration, ToolCallExecutionResult } from './geminiTools.ts';
import {
  checkPreviewHealth,
  detectExecutionCapabilities,
  recordTestResult,
  runAllowlistedCommand,
  runProjectGitDiff,
  runStaticSecurityScan,
  startPreviewSession,
  stopPreviewSession,
} from './executionWorker.ts';
import {
  createWorkspaceDirectory,
  editWorkspaceFile,
  emitDevEvent,
  inspectWorkspaceProject,
  listWorkspaceFiles,
  readWorkspaceFile,
  resolveWorkspacePath,
  searchWorkspaceCode,
  writeWorkspaceFile,
} from './workspaceManager.ts';

export type AgentRoleKey =
  | 'ceo'
  | 'product_manager'
  | 'cto'
  | 'database_engineer'
  | 'backend_developer'
  | 'frontend_developer'
  | 'ai_engineer'
  | 'qa_engineer'
  | 'security_engineer'
  | 'devops';

export interface ToolContext {
  companyId: number;
  devProjectId: number;
  stepId: number;
  agentName: string;
  roleKey: AgentRoleKey;
}

interface ToolDefinition {
  name: string;
  description: string;
  allowedRoles: AgentRoleKey[];
  geminiSchema: Record<string, unknown>;
  zodSchema: z.ZodTypeAny;
  handler: (args: Record<string, unknown>, ctx: ToolContext, toolCallId: number) => Promise<ToolCallExecutionResult>;
}

const ALL_DEV_ROLES: AgentRoleKey[] = [
  'ceo',
  'product_manager',
  'cto',
  'database_engineer',
  'backend_developer',
  'frontend_developer',
  'ai_engineer',
  'qa_engineer',
  'security_engineer',
  'devops',
];

const WRITE_ROLES: AgentRoleKey[] = [
  'product_manager',
  'cto',
  'database_engineer',
  'backend_developer',
  'frontend_developer',
  'ai_engineer',
  'qa_engineer',
  'security_engineer',
  'devops',
];

const EXEC_ROLES: AgentRoleKey[] = [
  'cto',
  'database_engineer',
  'backend_developer',
  'frontend_developer',
  'ai_engineer',
  'qa_engineer',
  'security_engineer',
  'devops',
];

const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'create_directory',
    description: 'Create a directory inside the isolated project workspace.',
    allowedRoles: WRITE_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path inside the workspace.' },
      },
      required: ['path'],
    },
    zodSchema: z.object({ path: z.string().min(1).max(240) }),
    handler: async (args, ctx) => {
      const res = createWorkspaceDirectory(ctx.devProjectId, String(args['path']));
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'list_files',
    description: 'List files and directories inside the isolated project workspace.',
    allowedRoles: ALL_DEV_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        subDir: { type: 'string', description: 'Optional relative subdirectory (default ".").' },
      },
    },
    zodSchema: z.object({ subDir: z.string().max(240).optional() }),
    handler: async (args, ctx) => {
      const entries = listWorkspaceFiles(ctx.devProjectId, String(args['subDir'] ?? '.'));
      return { status: 'ok', data: { entries } };
    },
  },
  {
    name: 'read_file',
    description: 'Read a source or documentation file from the isolated project workspace.',
    allowedRoles: ALL_DEV_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace.' },
      },
      required: ['path'],
    },
    zodSchema: z.object({ path: z.string().min(1).max(300) }),
    handler: async (args, ctx) => {
      const res = readWorkspaceFile(ctx.devProjectId, String(args['path']), 32000);
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a real file inside the isolated project workspace with version tracking.',
    allowedRoles: WRITE_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace.' },
        content: { type: 'string', description: 'Full UTF-8 file contents.' },
        changeSummary: { type: 'string', description: 'Short summary of what changed.' },
      },
      required: ['path', 'content'],
    },
    zodSchema: z.object({
      path: z.string().min(1).max(300),
      content: z.string().max(500000),
      changeSummary: z.string().max(300).optional(),
    }),
    handler: async (args, ctx) => {
      const res = await writeWorkspaceFile({
        devProjectId: ctx.devProjectId,
        companyId: ctx.companyId,
        relPath: String(args['path']),
        content: String(args['content']),
        authorAgent: ctx.agentName,
        changeSummary: args['changeSummary'] ? String(args['changeSummary']) : undefined,
        stageKey: ctx.roleKey,
      });
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact target text snippet inside an existing workspace file.',
    allowedRoles: WRITE_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        targetText: { type: 'string', description: 'Exact existing snippet to replace.' },
        replacementText: { type: 'string', description: 'New text snippet.' },
        changeSummary: { type: 'string', description: 'Short reason for edit.' },
      },
      required: ['path', 'targetText', 'replacementText'],
    },
    zodSchema: z.object({
      path: z.string().min(1).max(300),
      targetText: z.string().min(1).max(200000),
      replacementText: z.string().max(200000),
      changeSummary: z.string().max(300).optional(),
    }),
    handler: async (args, ctx) => {
      const res = await editWorkspaceFile({
        devProjectId: ctx.devProjectId,
        companyId: ctx.companyId,
        relPath: String(args['path']),
        targetText: String(args['targetText']),
        replacementText: String(args['replacementText']),
        authorAgent: ctx.agentName,
        changeSummary: args['changeSummary'] ? String(args['changeSummary']) : undefined,
        stageKey: ctx.roleKey,
      });
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'search_code',
    description: 'Search text across all files inside the isolated project workspace.',
    allowedRoles: ALL_DEV_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive text to search.' },
      },
      required: ['query'],
    },
    zodSchema: z.object({ query: z.string().min(1).max(200) }),
    handler: async (args, ctx) => {
      const matches = searchWorkspaceCode(ctx.devProjectId, String(args['query']));
      return { status: 'ok', data: { matches, count: matches.length } };
    },
  },
  {
    name: 'inspect_project',
    description: 'Inspect the project workspace summary, directory structure, files, and runtime capabilities.',
    allowedRoles: ALL_DEV_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {},
    },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const summary = await inspectWorkspaceProject(ctx.devProjectId);
      const capabilities = detectExecutionCapabilities();
      return { status: 'ok', data: { ...summary, capabilities } };
    },
  },
  {
    name: 'execute_command',
    description: 'Run an allowlisted command inside the isolated workspace (e.g. python3 -m py_compile, node --check, git status). Arbitrary shell commands are blocked.',
    allowedRoles: EXEC_ROLES,
    geminiSchema: {
      type: 'object',
      properties: {
        binary: { type: 'string', description: 'Allowlisted binary: node, python3, npm, git.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Command argument array.' },
        cwdRel: { type: 'string', description: 'Optional relative working directory (default ".").' },
        label: { type: 'string', description: 'Short human-readable description of the command.' },
      },
      required: ['binary', 'args'],
    },
    zodSchema: z.object({
      binary: z.string().min(1).max(40),
      args: z.array(z.string().max(400)).max(25),
      cwdRel: z.string().max(200).optional(),
      label: z.string().max(180).optional(),
    }),
    handler: async (args, ctx, toolCallId) => {
      const res = await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: String(args['label'] ?? `${args['binary']} ${(args['args'] as string[]).join(' ')}`),
        binary: String(args['binary']),
        args: args['args'] as string[],
        cwdRel: args['cwdRel'] ? String(args['cwdRel']) : '.',
      });
      return {
        status: res.status === 'passed' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : res.status === 'timeout' ? 'timeout' : 'error',
        data: { ...res },
      };
    },
  },
  {
    name: 'install_dependencies',
    description: 'Install project dependencies via the configured execution worker or npm install inside frontend/backend directory.',
    allowedRoles: ['backend_developer', 'frontend_developer', 'devops'],
    geminiSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['frontend', 'backend'], description: 'Which directory to install dependencies in.' },
      },
      required: ['target'],
    },
    zodSchema: z.object({ target: z.enum(['frontend', 'backend']) }),
    handler: async (args, ctx, toolCallId) => {
      const target = String(args['target']);
      const caps = detectExecutionCapabilities();
      if (target === 'backend' && !caps.externalWorkerConfigured && !caps.pythonHasPip) {
        return {
          status: 'unavailable',
          data: {
            message: 'Host runtime has no pip/venv packages for Python dependency installation. Configure EXECUTION_WORKER_URL (see /worker/docker-compose.yml) to install FastAPI/pytest inside Docker.',
          },
        };
      }
      if (target === 'frontend') {
        const pkgPath = resolveWorkspacePath(ctx.devProjectId, 'frontend/package.json').absPath;
        if (!fs.existsSync(pkgPath)) {
          return { status: 'error', data: { message: 'frontend/package.json does not exist yet.' } };
        }
        const res = await runAllowlistedCommand({
          companyId: ctx.companyId,
          devProjectId: ctx.devProjectId,
          stepId: ctx.stepId,
          toolCallId,
          agentName: ctx.agentName,
          stageKey: ctx.roleKey,
          label: 'Install frontend npm dependencies',
          binary: 'npm',
          args: ['install', '--no-audit', '--no-fund'],
          cwdRel: 'frontend',
          timeoutMs: 90000,
        });
        return { status: res.status === 'passed' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : 'error', data: { ...res } };
      }
      const res = await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: 'Install backend dependencies via external worker',
        binary: 'pip3',
        args: ['install', '-r', 'requirements.txt'],
        cwdRel: 'backend',
        timeoutMs: 90000,
      });
      return { status: res.status === 'passed' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : 'error', data: { ...res } };
    },
  },
  {
    name: 'run_tests',
    description: 'Run real automated tests (python3 -m unittest, pytest when available, or node --test) inside the workspace and persist real pass/fail results.',
    allowedRoles: ['backend_developer', 'frontend_developer', 'qa_engineer', 'devops'],
    geminiSchema: {
      type: 'object',
      properties: {
        suite: { type: 'string', enum: ['python_unittest', 'python_syntax', 'node_test', 'pytest'], description: 'Test suite runner.' },
        target: { type: 'string', description: 'Optional relative file/folder path.' },
      },
      required: ['suite'],
    },
    zodSchema: z.object({
      suite: z.enum(['python_unittest', 'python_syntax', 'node_test', 'pytest']),
      target: z.string().max(200).optional(),
    }),
    handler: async (args, ctx, toolCallId) => {
      const suite = String(args['suite']);
      const target = args['target'] ? String(args['target']) : undefined;
      let binary = 'python3';
      let cmdArgs: string[] = [];
      let cwdRel = '.';
      let runType: 'unit' | 'syntax' = 'unit';

      if (suite === 'python_syntax') {
        runType = 'syntax';
        const pyFiles = listWorkspaceFiles(ctx.devProjectId, '.', false)
          .filter((f) => !f.isDir && f.relPath.endsWith('.py'))
          .map((f) => f.relPath);
        if (pyFiles.length === 0) {
          return { status: 'error', data: { message: 'No Python files found in workspace to check.' } };
        }
        cmdArgs = ['-m', 'py_compile', ...pyFiles.slice(0, 30)];
      } else if (suite === 'python_unittest') {
        cmdArgs = target
          ? ['-m', 'unittest', target, '-v']
          : ['-m', 'unittest', 'discover', '-s', 'tests', '-v'];
      } else if (suite === 'pytest') {
        cmdArgs = target ? ['-m', 'pytest', target, '-v'] : ['-m', 'pytest', 'tests', '-v'];
      } else {
        binary = 'node';
        cwdRel = target ? path.dirname(target) : '.';
        cmdArgs = ['--test', target ? path.basename(target) : 'tests'];
      }

      const res = await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: `Run ${suite}${target ? ` (${target})` : ''}`,
        binary,
        args: cmdArgs,
        cwdRel,
      });

      const combined = `${res.stdout}\n${res.stderr}`;
      const unittestRan = combined.match(/Ran\s+(\d+)\s+test/);
      const okMatch = /\bOK\b/.test(combined);
      const failedMatch = combined.match(/failures=(\d+)/i);
      const errMatch = combined.match(/errors=(\d+)/i);
      const totalRun = unittestRan ? Number(unittestRan[1]) : 0;
      const failCount = (failedMatch ? Number(failedMatch[1]) : 0) + (errMatch ? Number(errMatch[1]) : 0);
      const passCount =
        res.status === 'passed'
          ? Math.max(totalRun || 1, totalRun - failCount)
          : Math.max(0, totalRun - failCount);

      await recordTestResult({
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        commandRunId: res.commandRunId,
        runType,
        suiteName: suite,
        status: res.status === 'passed' && (suite !== 'python_unittest' || okMatch || totalRun > 0) ? 'passed' : res.status === 'unavailable' ? 'unavailable' : 'failed',
        passedCount: passCount,
        failedCount: res.status === 'passed' ? 0 : Math.max(1, failCount),
        output: combined,
        companyId: ctx.companyId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
      });

      return {
        status: res.status === 'passed' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : 'error',
        data: { ...res, passedCount: passCount, failedCount: failCount },
      };
    },
  },
  {
    name: 'build_application',
    description: 'Run the real frontend build (npm run build) inside frontend/ and record build status.',
    allowedRoles: ['frontend_developer', 'devops', 'cto'],
    geminiSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['frontend'], description: 'Build target.' },
      },
    },
    zodSchema: z.object({ target: z.enum(['frontend']).optional() }),
    handler: async (_args, ctx, toolCallId) => {
      const pkgAbs = resolveWorkspacePath(ctx.devProjectId, 'frontend/package.json').absPath;
      if (!fs.existsSync(pkgAbs)) {
        return { status: 'error', data: { message: 'frontend/package.json not found' } };
      }
      const res = await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: 'Build frontend application',
        binary: 'npm',
        args: ['run', 'build'],
        cwdRel: 'frontend',
        timeoutMs: 90000,
      });
      await recordTestResult({
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        commandRunId: res.commandRunId,
        runType: 'build',
        suiteName: 'frontend_build',
        status: res.status === 'passed' ? 'passed' : res.status === 'unavailable' ? 'unavailable' : 'failed',
        passedCount: res.status === 'passed' ? 1 : 0,
        failedCount: res.status === 'passed' ? 0 : 1,
        output: `${res.stdout}\n${res.stderr}`,
        companyId: ctx.companyId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
      });
      return { status: res.status === 'passed' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : 'error', data: { ...res } };
    },
  },
  {
    name: 'start_application',
    description: 'Start the built application preview session via the configured external Docker execution worker.',
    allowedRoles: ['devops'],
    geminiSchema: { type: 'object', properties: {} },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const session = await startPreviewSession(ctx.companyId, ctx.devProjectId, ctx.agentName);
      return {
        status: session.status === 'running' ? 'ok' : session.status === 'unavailable' ? 'unavailable' : 'error',
        data: { session },
      };
    },
  },
  {
    name: 'stop_application',
    description: 'Stop the running application preview session.',
    allowedRoles: ['devops'],
    geminiSchema: { type: 'object', properties: {} },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const session = await stopPreviewSession(ctx.companyId, ctx.devProjectId, ctx.agentName);
      return { status: 'ok', data: { session } };
    },
  },
  {
    name: 'inspect_runtime_logs',
    description: 'Inspect the latest preview runtime logs for the project.',
    allowedRoles: ['devops', 'qa_engineer', 'backend_developer', 'cto'],
    geminiSchema: { type: 'object', properties: {} },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db
        .select()
        .from(devPreviewSessions)
        .where(eq(devPreviewSessions.devProjectId, ctx.devProjectId))
        .limit(5);
      return { status: 'ok', data: { sessions: rows } };
    },
  },
  {
    name: 'check_application_health',
    description: 'Run a real health check against the running application preview.',
    allowedRoles: ['devops', 'qa_engineer'],
    geminiSchema: { type: 'object', properties: {} },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const res = await checkPreviewHealth(ctx.companyId, ctx.devProjectId, ctx.agentName);
      return {
        status: res.status === 'healthy' ? 'ok' : res.status === 'unavailable' ? 'unavailable' : 'error',
        data: res,
      };
    },
  },
  {
    name: 'git_diff',
    description: 'Show git status and unstaged diff inside the project workspace.',
    allowedRoles: ALL_DEV_ROLES,
    geminiSchema: { type: 'object', properties: {} },
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const res = await runProjectGitDiff(ctx.companyId, ctx.devProjectId, ctx.agentName);
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'git_commit',
    description: 'Stage all workspace files and create a local git commit inside the isolated project repo.',
    allowedRoles: ['cto', 'backend_developer', 'frontend_developer', 'database_engineer', 'qa_engineer', 'devops'],
    geminiSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Commit message.' },
      },
      required: ['message'],
    },
    zodSchema: z.object({ message: z.string().min(3).max(200) }),
    handler: async (args, ctx, toolCallId) => {
      await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: 'Ensure git repo initialized',
        binary: 'git',
        args: ['init'],
      });
      await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: 'Stage workspace files',
        binary: 'git',
        args: ['add', '-A'],
      });
      const res = await runAllowlistedCommand({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        toolCallId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        label: 'Commit workspace snapshot',
        binary: 'git',
        args: ['commit', '-m', String(args['message'])],
      });
      return {
        status: res.status === 'passed' ? 'ok' : 'error',
        data: { ...res },
      };
    },
  },
  {
    name: 'generate_documentation',
    description: 'Write structured markdown documentation into docs/ or README.md inside the workspace.',
    allowedRoles: ['ceo', 'product_manager', 'cto', 'devops', 'qa_engineer', 'security_engineer'],
    geminiSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target doc path (e.g. docs/PRD.md or README.md).' },
        content: { type: 'string', description: 'Markdown documentation content.' },
      },
      required: ['path', 'content'],
    },
    zodSchema: z.object({
      path: z.string().min(1).max(240),
      content: z.string().min(1).max(300000),
    }),
    handler: async (args, ctx) => {
      const target = String(args['path']);
      if (!/\.md$/i.test(target)) {
        return { status: 'error', data: { message: 'Documentation path must end in .md' } };
      }
      const res = await writeWorkspaceFile({
        devProjectId: ctx.devProjectId,
        companyId: ctx.companyId,
        relPath: target,
        content: String(args['content']),
        authorAgent: ctx.agentName,
        changeSummary: `Generated documentation ${target}`,
        stageKey: ctx.roleKey,
      });
      return { status: 'ok', data: res };
    },
  },
  {
    name: 'request_founder_approval',
    description: 'Create an explicit approval request for the Human Founder before deployment, external APIs, or sensitive decisions.',
    allowedRoles: ['ceo', 'cto', 'security_engineer', 'devops'],
    geminiSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short approval title.' },
        description: { type: 'string', description: 'Why Founder approval is needed and key risks.' },
        category: { type: 'string', enum: ['architecture', 'strategy', 'policy', 'budget', 'sales_outreach'] },
      },
      required: ['title', 'description'],
    },
    zodSchema: z.object({
      title: z.string().min(3).max(160),
      description: z.string().min(5).max(3000),
      category: z.enum(['architecture', 'strategy', 'policy', 'budget', 'sales_outreach']).optional(),
    }),
    handler: async (args, ctx) => {
      const [row] = await db
        .insert(approvals)
        .values({
          companyId: ctx.companyId,
          requestedByName: ctx.agentName,
          category: String(args['category'] ?? 'architecture'),
          title: String(args['title']),
          description: String(args['description']),
          status: 'pending',
        })
        .returning();
      await emitDevEvent({
        companyId: ctx.companyId,
        devProjectId: ctx.devProjectId,
        eventType: 'approval',
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
        summary: `Requested Founder approval #${row.id}: ${row.title}`,
        payload: { approvalId: row.id },
      });
      return { status: 'ok', data: { approvalId: row.id, status: 'pending' } };
    },
  },
];

// Security Engineer also benefits from an internal static scanner invoked directly by the orchestrator
export { runStaticSecurityScan };

export function getToolDeclarationsForRole(roleKey: AgentRoleKey): GeminiFunctionToolDeclaration[] {
  return TOOL_DEFINITIONS.filter((t) => t.allowedRoles.includes(roleKey)).map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.geminiSchema,
  }));
}

export async function executeAuthorizedTool(
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolCallExecutionResult> {
  const startedAt = Date.now();
  const def = TOOL_DEFINITIONS.find((t) => t.name === name);

  if (!def) {
    return {
      status: 'denied',
      data: { error: `Unknown tool: ${name}` },
    };
  }

  if (!def.allowedRoles.includes(ctx.roleKey)) {
    const [callRow] = await db
      .insert(devToolCalls)
      .values({
        devProjectId: ctx.devProjectId,
        stepId: ctx.stepId,
        agentName: ctx.agentName,
        toolName: name,
        argsJson: rawArgs,
        resultJson: { error: `Role ${ctx.roleKey} is not authorized to execute ${name}` },
        status: 'denied',
        durationMs: Date.now() - startedAt,
      })
      .returning();
    await emitDevEvent({
      companyId: ctx.companyId,
      devProjectId: ctx.devProjectId,
      eventType: 'tool_result',
      agentName: ctx.agentName,
      stageKey: ctx.roleKey,
      summary: `Denied unauthorized tool call: ${name}`,
      payload: { toolCallId: callRow.id, status: 'denied' },
    });
    return {
      status: 'denied',
      data: { error: `Role ${ctx.roleKey} is not authorized to execute ${name}` },
    };
  }

  const parsed = def.zodSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const msg = `Invalid tool arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join('; ')}`;
    await db.insert(devToolCalls).values({
      devProjectId: ctx.devProjectId,
      stepId: ctx.stepId,
      agentName: ctx.agentName,
      toolName: name,
      argsJson: rawArgs,
      resultJson: { error: msg },
      status: 'error',
      durationMs: Date.now() - startedAt,
    });
    return { status: 'error', data: { error: msg } };
  }

  const [pendingRow] = await db
    .insert(devToolCalls)
    .values({
      devProjectId: ctx.devProjectId,
      stepId: ctx.stepId,
      agentName: ctx.agentName,
      toolName: name,
      argsJson: parsed.data as Record<string, unknown>,
      resultJson: {},
      status: 'ok',
      durationMs: 0,
    })
    .returning();

  await emitDevEvent({
    companyId: ctx.companyId,
    devProjectId: ctx.devProjectId,
    eventType: 'tool_call',
    agentName: ctx.agentName,
    stageKey: ctx.roleKey,
    summary: `Calling ${name}(${Object.keys(parsed.data as Record<string, unknown>).join(', ')})`,
    payload: { toolCallId: pendingRow.id, toolName: name },
  });

  let result: ToolCallExecutionResult;
  try {
    result = await def.handler(parsed.data as Record<string, unknown>, ctx, pendingRow.id);
  } catch (err) {
    result = {
      status: 'error',
      data: { error: err instanceof Error ? err.message : String(err) },
    };
  }

  const durationMs = Date.now() - startedAt;
  const serializedResult = JSON.parse(
    JSON.stringify(result.data).slice(0, 14000) === JSON.stringify(result.data)
      ? JSON.stringify(result.data)
      : JSON.stringify({ truncated: true, preview: JSON.stringify(result.data).slice(0, 12000) }),
  ) as Record<string, unknown>;

  await db
    .update(devToolCalls)
    .set({
      resultJson: serializedResult,
      status: result.status,
      durationMs,
    })
    .where(eq(devToolCalls.id, pendingRow.id));

  await emitDevEvent({
    companyId: ctx.companyId,
    devProjectId: ctx.devProjectId,
    eventType: 'tool_result',
    agentName: ctx.agentName,
    stageKey: ctx.roleKey,
    summary: `${name} → ${result.status} (${durationMs}ms)`,
    payload: { toolCallId: pendingRow.id, toolName: name, status: result.status, durationMs },
  });

  return result;
}
