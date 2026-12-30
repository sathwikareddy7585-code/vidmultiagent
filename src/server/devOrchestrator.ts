import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  approvals,
  companies,
  communications,
  devApiUsage,
  devCommandRuns,
  devEvents,
  devFiles,
  devPreviewSessions,
  devProjects,
  devTestResults,
  devToolCalls,
  devWorkflowSteps,
} from '../db/schema.ts';
import { recordActivity } from './dbHelpers.ts';
import {
  checkPreviewHealth,
  detectExecutionCapabilities,
  recordTestResult,
  runAllowlistedCommand,
  runStaticSecurityScan,
  startPreviewSession,
} from './executionWorker.ts';
import { inspectAllExecutionProviders } from './executionProviders.ts';
import { detectHardwareSummary } from './hardwareConfig.ts';
import { runUnifiedToolLoop } from './aiProvider.ts';
import { isQuotaError } from './nativeCompactPipeline.ts';
import { executeAuthorizedTool, getToolDeclarationsForRole, type AgentRoleKey } from './toolRegistry.ts';
import {
  emitDevEvent,
  initializeProjectWorkspace,
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
} from './workspaceManager.ts';
import { broadcastCompanyEvent } from './ws.ts';

interface StageBlueprint {
  stageKey: AgentRoleKey | 'founder_approval';
  title: string;
  agentName: string;
  agentRole: string;
  parallelGroup: number;
  dependsOnKeys: string[];
  maxAttempts: number;
  goalInstruction: (project: typeof devProjects.$inferSelect, capsNote: string) => string;
  requiredMinFiles?: number;
}

function needsAiEngineer(idea: string): boolean {
  return /\b(ai|llm|agent|agentic|rag|embedding|assistant|chatbot|ml|machine learning|nlp|recommend|semantic|gemini|openai|prompt)\b/i.test(idea);
}

function buildStageBlueprints(techStack: string): StageBlueprint[] {
  const isFastApi = techStack.includes('fastapi');
  return [
    {
      stageKey: 'ceo',
      title: 'CEO Strategic Brief & Delegation',
      agentName: 'Elena Vance',
      agentRole: 'Chief Executive Officer (CEO)',
      parallelGroup: 0,
      dependsOnKeys: [],
      maxAttempts: 2,
      goalInstruction: (p, capsNote) =>
        [
          `You are the CEO initiating autonomous product development for "${p.name}".`,
          `Founder idea: ${p.idea}`,
          p.requirementsOverride ? `Founder requirement updates: ${p.requirementsOverride}` : '',
          `Target stack: ${p.techStack}. Runtime note: ${capsNote}`,
          'Use `generate_documentation` to write `docs/PROJECT_CHARTER.md` with business objective, success metrics, departments involved, MVP scope, non-goals, and governance gates (no external deployment without Founder approval).',
          'Then reply with a concise executive decision summary delegating to Product Manager.',
        ]
          .filter(Boolean)
          .join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'product_manager',
      title: 'Product Requirements & User Stories',
      agentName: 'Maya Lin',
      agentRole: 'Product Manager Agent',
      parallelGroup: 1,
      dependsOnKeys: ['ceo'],
      maxAttempts: 2,
      goalInstruction: (p) =>
        [
          `Read docs/PROJECT_CHARTER.md using read_file first.`,
          `Create a concrete PRD in docs/PRD.md using generate_documentation for "${p.name}".`,
          'Include: personas, prioritized user stories (P0/P1), functional requirements, exact API behavior, acceptance criteria, and edge cases.',
          p.requirementsOverride ? `Incorporate Founder update: ${p.requirementsOverride}` : '',
          'Reply with a concise handover summary for the CTO.',
        ]
          .filter(Boolean)
          .join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'cto',
      title: 'Architecture, Contracts & Task Plan',
      agentName: 'Dr. Vikram Rao',
      agentRole: 'Chief Technology Officer (CTO)',
      parallelGroup: 2,
      dependsOnKeys: ['product_manager'],
      maxAttempts: 2,
      goalInstruction: (p, capsNote) =>
        [
          `Read docs/PRD.md using read_file first.`,
          `Design the full software architecture for "${p.name}" (${p.techStack}). Runtime capabilities: ${capsNote}`,
          'Write TWO files using write_file/generate_documentation:',
          '1. docs/ARCHITECTURE.md — directory layout, database schema, REST API contracts (exact paths, request/response JSON, status codes), frontend page/component plan, error handling, and security controls.',
          '2. docs/ENGINEERING_TASKS.md — concrete task checklist for Database, Backend, Frontend, AI (if applicable), QA, Security, and DevOps agents.',
          isFastApi
            ? 'Design the Python FastAPI backend (`backend/main.py`, `backend/database.py`, `backend/models.py`, `backend/schemas.py`, `backend/requirements.txt`) with SQLite persistence so it runs cleanly with zero external DB setup.'
            : 'Design a clean Node.js backend (`backend/server.mjs`, `backend/db.mjs`) with persistent storage and REST CRUD APIs.',
          'Reply with a concise architectural handover summary.',
        ].join('\n\n'),
      requiredMinFiles: 2,
    },
    {
      stageKey: 'database_engineer',
      title: 'Database Schema & Migrations',
      agentName: 'Priya Nair',
      agentRole: 'Database Engineer Agent',
      parallelGroup: 3,
      dependsOnKeys: ['cto'],
      maxAttempts: 2,
      goalInstruction: (p) =>
        [
          `Read docs/ARCHITECTURE.md first.`,
          `Create real database schema and migration scripts inside \`database/\` for "${p.name}".`,
          'Write `database/schema.sql` (normalized tables, primary keys, constraints, timestamps, indexes), `database/migrate.py` (idempotent Python sqlite3 migration runner with zero external deps), and `database/seed_data.sql` (minimal optional seed marked clearly).',
          isFastApi
            ? 'Run python3 -m py_compile database/migrate.py using execute_command to verify real syntax.'
            : 'Verify files are cleanly written and structured.',
          'Reply with a concise summary of created schema files.',
        ].join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'backend_developer',
      title: 'Backend API Implementation',
      agentName: 'Lucas Meyer',
      agentRole: 'Backend Developer Agent',
      parallelGroup: 3,
      dependsOnKeys: ['cto'],
      maxAttempts: 2,
      goalInstruction: (p) =>
        [
          `Read docs/ARCHITECTURE.md and docs/PRD.md first.`,
          isFastApi
            ? 'Implement a complete, production-clean Python FastAPI + SQLite backend in `backend/`:\n- `backend/requirements.txt`\n- `backend/database.py` (sqlite3 connection, parameterized queries ONLY, auto table creation, context manager)\n- `backend/schemas.py` (Pydantic request/response models)\n- `backend/service.py` (pure business/CRUD service layer using sqlite3 so it can be unit tested directly with Python stdlib `unittest` even without FastAPI installed!)\n- `backend/main.py` (FastAPI app exposing `/api/health` and full CRUD endpoints, CORS restricted via env var, clear 404/422 handling)'
            : 'Implement a complete Node.js REST backend in `backend/server.mjs` and `backend/store.mjs` with `/api/health`, full CRUD endpoints, input validation, and JSON/SQLite file persistence.',
          'After writing files, verify syntax with `run_tests` (suite: `python_syntax` for Python, or `execute_command` `node --check backend/server.mjs` for Node). Fix any real syntax errors immediately.',
          'Reply with exact endpoints created and verification result.',
        ].join('\n\n'),
      requiredMinFiles: 2,
    },
    {
      stageKey: 'frontend_developer',
      title: 'Frontend Application Implementation',
      agentName: 'Hannah Park',
      agentRole: 'Frontend Developer Agent',
      parallelGroup: 3,
      dependsOnKeys: ['cto'],
      maxAttempts: 2,
      goalInstruction: (p) =>
        [
          `Read docs/ARCHITECTURE.md and docs/PRD.md first.`,
          `Create a complete, responsive React + TypeScript + Vite frontend inside \`frontend/\` for "${p.name}".`,
          'Write real files:\n- `frontend/package.json`\n- `frontend/index.html`\n- `frontend/vite.config.ts` (with API proxy to `http://127.0.0.1:8000` for `/api`)\n- `frontend/tsconfig.json`\n- `frontend/src/main.tsx`\n- `frontend/src/types.ts`\n- `frontend/src/api.ts` (real fetch client calling backend CRUD endpoints, no mock fallback arrays)\n- `frontend/src/App.tsx` (complete working UI with create/view/update/delete, status filters, inline error banner, loading states, clean responsive styling in `frontend/src/styles.css`).',
          'Never hardcode API keys in frontend code.',
          'Reply with a concise list of created components and API wiring.',
        ].join('\n\n'),
      requiredMinFiles: 3,
    },
    {
      stageKey: 'ai_engineer',
      title: 'AI Module & Agentic Capabilities',
      agentName: 'Dr. Aria Chen',
      agentRole: 'AI Engineer Agent',
      parallelGroup: 3,
      dependsOnKeys: ['cto'],
      maxAttempts: 2,
      goalInstruction: (p) =>
        [
          `Read docs/ARCHITECTURE.md and docs/PRD.md first.`,
          `Implement the AI module required by "${p.name}" inside \`backend/ai_module.py\` (or \`backend/ai_service.mjs\` for Node).`,
          'Use environment variable `GEMINI_API_KEY` on the server only (never hardcode keys, never silently return fake AI responses when key is missing). Include structured prompting, input sanitization, timeout handling, and clean fallback error messages.',
          'Run syntax check via `run_tests` (`python_syntax`) or `execute_command`.',
          'Reply with a concise summary of the AI integration.',
        ].join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'qa_engineer',
      title: 'Automated Tests & Real Verification',
      agentName: 'Ethan Brooks',
      agentRole: 'QA Engineer Agent',
      parallelGroup: 4,
      dependsOnKeys: ['database_engineer', 'backend_developer', 'frontend_developer', 'ai_engineer'],
      maxAttempts: 2,
      goalInstruction: (_p, capsNote) =>
        [
          `Inspect the workspace using list_files and read key files in backend/, database/, and frontend/. Runtime note: ${capsNote}`,
          isFastApi
            ? 'Write REAL automated test files in `tests/`:\n1. `tests/test_service.py` — thorough stdlib `unittest` suite testing the real `backend/service.py` CRUD lifecycle (create, list, get, update, delete, validation/not-found errors, persistence across reopen with a temp SQLite file!). Ensure imports work cleanly from project root (`sys.path.insert(0, ...)`).\n2. `tests/test_api_fastapi.py` — FastAPI TestClient integration tests (for running inside Docker worker when FastAPI/pytest are installed).'
            : 'Write real automated tests in `tests/api.test.mjs` using Node built-in `node:test` and `node:assert/strict` testing store/CRUD persistence and validation.',
          isFastApi
            ? 'Execute BOTH `run_tests` with `suite: "python_syntax"` AND `run_tests` with `suite: "python_unittest"` targeting `tests/test_service.py`. Report EXACT real pass/fail output — NEVER fabricate passing results.'
            : 'Execute `run_tests` with `suite: "node_test"` targeting `tests/api.test.mjs`. Report EXACT real pass/fail output.',
          'If any test fails due to a bug you see, report the exact failure output clearly so the self-healing loop can fix it.',
        ].join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'security_engineer',
      title: 'Security Code Audit & Hardening',
      agentName: 'Isabella Rossi',
      agentRole: 'Security Engineer Agent',
      parallelGroup: 5,
      dependsOnKeys: ['qa_engineer'],
      maxAttempts: 2,
      goalInstruction: () =>
        [
          'Audit the generated workspace files using list_files, search_code, and read_file.',
          'Check for: hardcoded secrets, SQL injection (ensure parameterized queries only), shell injection (`shell=True`), unsafe DOM rendering (`innerHTML`, `dangerouslySetInnerHTML`), missing validation, overly permissive CORS, and `.env.example` hygiene.',
          'Write `docs/SECURITY_AUDIT.md` listing real findings with file paths, severity, and remediation status. If you see a concrete critical/high issue in a file, fix it with `edit_file`.',
          'Reply with a concise security verdict.',
        ].join('\n\n'),
      requiredMinFiles: 1,
    },
    {
      stageKey: 'devops',
      title: 'Deployment Configs, Build & Release Prep',
      agentName: 'Devon Mercer',
      agentRole: 'DevOps Engineer Agent',
      parallelGroup: 6,
      dependsOnKeys: ['security_engineer'],
      maxAttempts: 2,
      goalInstruction: (p, capsNote) =>
        [
          `Inspect the project workspace and prepare runnable deployment artifacts for "${p.name}". Runtime capabilities: ${capsNote}`,
          'Create/update:\n1. `Dockerfile` (multi-stage or clean backend/frontend container)\n2. `docker-compose.yml` (backend + frontend + volumes)\n3. `.env.example` (no secrets)\n4. `README.md` with exact local setup, install, test, build, and startup commands.',
          'Call `git_commit` with message `"Initial autonomous product build"` to snapshot the workspace.',
          'Call `start_application` to attempt starting the preview via external execution worker (it will honestly return `unavailable` if no Docker worker is attached — report that truth accurately, do not claim it is running if it is not!).',
          'Call `request_founder_approval` to queue deployment approval for the Human Founder.',
        ].join('\n\n'),
      requiredMinFiles: 2,
    },
  ];
}

// In-memory tracker of active runs (only used to avoid duplicate concurrent starts on the same project)
const activeRunIds = new Set<number>();

export async function recoverInterruptedDevProjects(): Promise<void> {
  const runningProjects = await db.select().from(devProjects).where(eq(devProjects.status, 'running'));
  for (const proj of runningProjects) {
    if (activeRunIds.has(proj.id)) continue;
    await db
      .update(devProjects)
      .set({ status: 'paused', updatedAt: new Date() })
      .where(eq(devProjects.id, proj.id));
    await db
      .update(devWorkflowSteps)
      .set({ status: 'pending', updatedAt: new Date() })
      .where(and(eq(devWorkflowSteps.devProjectId, proj.id), eq(devWorkflowSteps.status, 'running')));
    await emitDevEvent({
      companyId: proj.companyId,
      devProjectId: proj.id,
      eventType: 'stage',
      agentName: 'System Recovery',
      summary: 'Server restarted while workflow was active. Project safely paused at last persisted checkpoint — click Resume to continue.',
    });
  }
}

export async function createDevProject(params: {
  companyId: number;
  name: string;
  idea: string;
  techStack: string;
  maxToolCallsPerStep?: number;
  maxDebugRetries?: number;
}) {
  const [company] = await db.select().from(companies).where(eq(companies.id, params.companyId)).limit(1);
  if (!company) throw new Error('Company not found.');

  const slug =
    params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'product';

  const caps = detectExecutionCapabilities();

  const [created] = await db
    .insert(devProjects)
    .values({
      companyId: params.companyId,
      slug,
      name: params.name.trim(),
      idea: params.idea.trim(),
      techStack: params.techStack,
      status: 'queued',
      currentStage: 'queued',
      workspaceRelPath: 'workspace/pending',
      executionMode: caps.activeMode,
      maxToolCallsPerStep: Math.min(Math.max(params.maxToolCallsPerStep ?? 14, 4), 24),
      maxDebugRetries: Math.min(Math.max(params.maxDebugRetries ?? 2, 0), 3),
    })
    .returning();

  const relPath = await initializeProjectWorkspace(created.id, params.companyId, created.name, created.idea);
  const [updated] = await db
    .update(devProjects)
    .set({ workspaceRelPath: relPath, updatedAt: new Date() })
    .where(eq(devProjects.id, created.id))
    .returning();

  const useAi = needsAiEngineer(params.idea);
  const blueprints = buildStageBlueprints(params.techStack);

  for (const bp of blueprints) {
    const isSkipped = bp.stageKey === 'ai_engineer' && !useAi;
    await db.insert(devWorkflowSteps).values({
      devProjectId: updated.id,
      stageKey: bp.stageKey,
      title: bp.title,
      agentName: bp.agentName,
      agentRole: bp.agentRole,
      parallelGroup: bp.parallelGroup,
      dependsOnKeys: bp.dependsOnKeys,
      status: isSkipped ? 'skipped' : 'pending',
      maxAttempts: bp.maxAttempts,
      outputSummary: isSkipped ? 'Skipped: product idea does not explicitly require a custom AI/ML module.' : '',
    });
  }

  await emitDevEvent({
    companyId: params.companyId,
    devProjectId: updated.id,
    eventType: 'stage',
    agentName: 'System',
    summary: `Initialized isolated workspace ${relPath} (${caps.activeMode}) with ${blueprints.length} workflow stages${useAi ? ' (AI Engineer enabled)' : ' (AI Engineer skipped)'}.`,
  });

  await recordActivity({
    companyId: params.companyId,
    actorType: 'founder',
    actorName: 'Founder',
    action: 'dev_project_created',
    entityType: 'project',
    entityId: updated.id,
    details: `Created autonomous product development workspace "${updated.name}" (${updated.techStack}).`,
  });

  return updated;
}

export async function getDevProjectSnapshot(companyId: number, devProjectId: number) {
  const [project] = await db
    .select()
    .from(devProjects)
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .limit(1);
  if (!project) return null;

  const [steps, files, commandRuns, testResults, toolCalls, previews, events, usage] = await Promise.all([
    db.select().from(devWorkflowSteps).where(eq(devWorkflowSteps.devProjectId, devProjectId)).orderBy(asc(devWorkflowSteps.parallelGroup), asc(devWorkflowSteps.id)),
    db.select().from(devFiles).where(eq(devFiles.devProjectId, devProjectId)).orderBy(asc(devFiles.relPath)),
    db.select().from(devCommandRuns).where(eq(devCommandRuns.devProjectId, devProjectId)).orderBy(desc(devCommandRuns.createdAt)).limit(60),
    db.select().from(devTestResults).where(eq(devTestResults.devProjectId, devProjectId)).orderBy(desc(devTestResults.createdAt)).limit(40),
    db.select().from(devToolCalls).where(eq(devToolCalls.devProjectId, devProjectId)).orderBy(desc(devToolCalls.createdAt)).limit(100),
    db.select().from(devPreviewSessions).where(eq(devPreviewSessions.devProjectId, devProjectId)).orderBy(desc(devPreviewSessions.createdAt)).limit(10),
    db.select().from(devEvents).where(eq(devEvents.devProjectId, devProjectId)).orderBy(desc(devEvents.createdAt)).limit(150),
    db.select().from(devApiUsage).where(eq(devApiUsage.devProjectId, devProjectId)).orderBy(desc(devApiUsage.createdAt)).limit(80),
  ]);

  const diskFiles = listWorkspaceFiles(devProjectId, '.', false);

  return {
    project,
    steps,
    files,
    diskFiles,
    commandRuns,
    testResults,
    toolCalls,
    previews,
    events,
    usage,
    capabilities: detectExecutionCapabilities(),
  };
}

async function isProjectPausedOrCancelled(devProjectId: number): Promise<boolean> {
  const [proj] = await db
    .select({ status: devProjects.status, companyId: devProjects.companyId })
    .from(devProjects)
    .where(eq(devProjects.id, devProjectId))
    .limit(1);
  if (!proj) return true;
  if (proj.status === 'paused' || proj.status === 'cancelled') return true;
  const [comp] = await db
    .select({ workflowStatus: companies.workflowStatus })
    .from(companies)
    .where(eq(companies.id, proj.companyId))
    .limit(1);
  return comp?.workflowStatus === 'paused';
}

function buildCapsSummary(): string {
  const c = detectExecutionCapabilities();
  return `mode=${c.activeMode}, node=${c.nodeVersion ?? 'missing'}, python=${c.pythonVersion ?? 'missing'}, pip=${c.pythonHasPip}, fastapi=${c.pythonHasFastApi}, pytest=${c.pythonHasPytest}, docker=${c.dockerAvailable}, externalWorker=${c.externalWorkerConfigured}`;
}

async function runSingleStage(project: typeof devProjects.$inferSelect, step: typeof devWorkflowSteps.$inferSelect): Promise<{
  status: 'completed' | 'failed' | 'aborted';
  errorMessage?: string;
}> {
  const blueprints = buildStageBlueprints(project.techStack);
  const bp = blueprints.find((b) => b.stageKey === step.stageKey);
  if (!bp || bp.stageKey === 'founder_approval') {
    return { status: 'completed' };
  }
  const roleKey = bp.stageKey as AgentRoleKey;

  const filesBefore = listWorkspaceFiles(project.id, '.', false).filter((f) => !f.isDir).length;
  const toolCallsBefore = await db
    .select({ id: devToolCalls.id })
    .from(devToolCalls)
    .where(and(eq(devToolCalls.devProjectId, project.id), eq(devToolCalls.stepId, step.id)));

  await db
    .update(devWorkflowSteps)
    .set({
      status: 'running',
      attemptCount: step.attemptCount + 1,
      startedAt: new Date(),
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(devWorkflowSteps.id, step.id));

  await db
    .update(devProjects)
    .set({ currentStage: step.stageKey, updatedAt: new Date() })
    .where(eq(devProjects.id, project.id));

  await emitDevEvent({
    companyId: project.companyId,
    devProjectId: project.id,
    eventType: 'stage',
    agentName: bp.agentName,
    stageKey: step.stageKey,
    summary: `Started stage: ${step.title}`,
  });

  const capsSummary = buildCapsSummary();
  const prompt = bp.goalInstruction(project, capsSummary);
  const systemInstruction = [
    `You are ${bp.agentName}, ${bp.agentRole} inside AutoCompany's real autonomous software engineering organization.`,
    `You operate inside an isolated workspace for project "${project.name}" (${project.workspaceRelPath}).`,
    'CRITICAL RULES:',
    '- Use your real authorized tools (write_file, read_file, edit_file, generate_documentation, execute_command, run_tests, git_commit, etc.) to perform ACTUAL work.',
    '- NEVER pretend a file was written, a command succeeded, or a test passed if the tool did not actually succeed.',
    '- NEVER hardcode secrets, API keys, or passwords.',
    '- Use parameterized SQL queries and safe DOM bindings.',
    '- Keep your final summary concise and factual based strictly on actual tool outputs.',
  ].join('\n');

  const tools = getToolDeclarationsForRole(roleKey);
  const writtenPaths: string[] = [];

  try {
    const result = await runUnifiedToolLoop({
      companyId: project.companyId,
      devProjectId: project.id,
      agentName: bp.agentName,
      operation: `stage:${step.stageKey}`,
      systemInstruction,
      initialPrompt: prompt,
      tools,
      maxTurns: project.maxToolCallsPerStep,
      thinkingLevel: 'low',
      shouldAbort: () => isProjectPausedOrCancelled(project.id),
      onTurnText: async (text, turn) => {
        await emitDevEvent({
          companyId: project.companyId,
          devProjectId: project.id,
          eventType: 'decision',
          agentName: bp.agentName,
          stageKey: step.stageKey,
          summary: text.slice(0, 260),
          payload: { turn },
        });
      },
      executeTool: async (name, args) => {
        const out = await executeAuthorizedTool(name, args, {
          companyId: project.companyId,
          devProjectId: project.id,
          stepId: step.id,
          agentName: bp.agentName,
          roleKey,
        });
        if ((name === 'write_file' || name === 'edit_file' || name === 'generate_documentation') && out.status === 'ok' && typeof args['path'] === 'string') {
          writtenPaths.push(String(args['path']));
        }
        return out;
      },
    });

    if (result.aborted) {
      await db
        .update(devWorkflowSteps)
        .set({ status: 'pending', updatedAt: new Date() })
        .where(eq(devWorkflowSteps.id, step.id));
      return { status: 'aborted' };
    }

    // Security Engineer also runs our deterministic static scanner
    if (roleKey === 'security_engineer') {
      const scan = runStaticSecurityScan(project.id);
      await recordTestResult({
        devProjectId: project.id,
        stepId: step.id,
        runType: 'security_scan',
        suiteName: 'static_security_scan',
        status: scan.status,
        passedCount: scan.scannedFiles - scan.findings.filter((f) => f.severity === 'high').length,
        failedCount: scan.findings.filter((f) => f.severity === 'high').length,
        output: JSON.stringify(scan, null, 2),
        companyId: project.companyId,
        agentName: bp.agentName,
        stageKey: step.stageKey,
      });
    }

    // Enforce real verifiable output (never mark completed just because LLM returned text!)
    const filesAfter = listWorkspaceFiles(project.id, '.', false).filter((f) => !f.isDir).length;
    const minFiles = bp.requiredMinFiles ?? 0;
    const producedFilesCount = writtenPaths.length;
    const newFilesCreated = Math.max(0, filesAfter - filesBefore);

    if (minFiles > 0 && producedFilesCount < minFiles && newFilesCreated < minFiles) {
      const errMsg = `Stage did not produce required workspace files (expected >= ${minFiles}, tool writes: ${producedFilesCount}).`;
      await db
        .update(devWorkflowSteps)
        .set({
          status: 'failed',
          errorMessage: errMsg,
          outputSummary: result.finalText.slice(0, 1200),
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devWorkflowSteps.id, step.id));
      await emitDevEvent({
        companyId: project.companyId,
        devProjectId: project.id,
        eventType: 'error',
        agentName: bp.agentName,
        stageKey: step.stageKey,
        summary: errMsg,
      });
      return { status: 'failed', errorMessage: errMsg };
    }

    const toolCallsAfter = await db
      .select({ id: devToolCalls.id })
      .from(devToolCalls)
      .where(and(eq(devToolCalls.devProjectId, project.id), eq(devToolCalls.stepId, step.id)));

    await db
      .update(devWorkflowSteps)
      .set({
        status: 'completed',
        outputSummary: (result.finalText || `Completed using ${result.toolCallsExecuted} tool call(s).`).slice(0, 1800),
        checkpointJson: {
          writtenPaths: Array.from(new Set(writtenPaths)),
          turnsExecuted: result.turnsExecuted,
          toolCallsExecuted: toolCallsAfter.length - toolCallsBefore.length,
          durationMs: result.totalDurationMs,
          estimatedCostUsd: result.estimatedCostUsd,
        },
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(devWorkflowSteps.id, step.id));

    await emitDevEvent({
      companyId: project.companyId,
      devProjectId: project.id,
      eventType: 'handover',
      agentName: bp.agentName,
      stageKey: step.stageKey,
      summary: `Completed ${step.title} (${writtenPaths.length} file write(s), ${result.toolCallsExecuted} tool call(s), ${(result.totalDurationMs / 1000).toFixed(1)}s).`,
      payload: { writtenPaths: Array.from(new Set(writtenPaths)), toolCalls: result.toolCallsExecuted },
    });

    await db.insert(communications).values({
      companyId: project.companyId,
      senderName: `${bp.agentName} (${bp.agentRole})`,
      receiverLabel: 'Development Pipeline',
      messageType: 'task_completion',
      priority: 'medium',
      content: `[${project.name}] Completed ${step.title}. Files written: ${Array.from(new Set(writtenPaths)).join(', ') || 'none'}. Summary: ${(result.finalText || '').slice(0, 400)}`,
      responseStatus: 'sent',
      hopCount: step.parallelGroup + 1,
    });

    return { status: 'completed' };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(errMsg)) {
      await db
        .update(devWorkflowSteps)
        .set({
          status: 'pending',
          errorMessage: errMsg.slice(0, 1000),
          updatedAt: new Date(),
        })
        .where(eq(devWorkflowSteps.id, step.id));
      await db
        .update(devProjects)
        .set({
          status: 'paused',
          currentStage: 'quota_paused',
          errorMessage: `Paused on free usage limit. Progress is preserved; resume when quota resets. ${errMsg.slice(0, 400)}`,
          updatedAt: new Date(),
        })
        .where(eq(devProjects.id, project.id));
      await emitDevEvent({
        companyId: project.companyId,
        devProjectId: project.id,
        eventType: 'stage',
        agentName: bp.agentName,
        stageKey: step.stageKey,
        summary: `Paused on usage limit — completed files and stages preserved. Click Resume when quota resets.`,
      });
      broadcastCompanyEvent(project.companyId, 'dev:project_status', { devProjectId: project.id, status: 'paused' });
      return { status: 'aborted', errorMessage: errMsg };
    }

    await db
      .update(devWorkflowSteps)
      .set({
        status: 'failed',
        errorMessage: errMsg.slice(0, 1000),
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(devWorkflowSteps.id, step.id));

    await emitDevEvent({
      companyId: project.companyId,
      devProjectId: project.id,
      eventType: 'error',
      agentName: bp.agentName,
      stageKey: step.stageKey,
      summary: `Stage failed: ${errMsg.slice(0, 300)}`,
    });

    return { status: 'failed', errorMessage: errMsg };
  }
}

/**
 * Real autonomous verification + self-healing debug loop.
 * Runs real syntax/unittest/node checks on disk and feeds actual errors back
 * to the responsible engineering agent via Gemini tool calling to patch real files.
 */
export async function runProjectVerification(companyId: number, devProjectId: number, agentName = 'QA Verification') {
  const diskFiles = listWorkspaceFiles(devProjectId, '.', false).filter((f) => !f.isDir);
  const pyFiles = diskFiles.filter((f) => f.relPath.endsWith('.py')).map((f) => f.relPath);
  const pyTests = diskFiles.filter((f) => f.relPath.startsWith('tests/') && f.relPath.endsWith('.py') && !f.relPath.includes('fastapi'));
  const nodeTests = diskFiles.filter((f) => f.relPath.startsWith('tests/') && /\.test\.(mjs|js|cjs)$/i.test(f.relPath));

  const results: Array<{ suite: string; status: string; exitCode: number | null; output: string }> = [];

  if (pyFiles.length > 0) {
    const syn = await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName,
      stageKey: 'qa_engineer',
      label: 'Python syntax compilation check',
      binary: 'python3',
      args: ['-m', 'py_compile', ...pyFiles.slice(0, 30)],
    });
    await recordTestResult({
      devProjectId,
      commandRunId: syn.commandRunId,
      runType: 'syntax',
      suiteName: 'python_py_compile',
      status: syn.status === 'passed' ? 'passed' : syn.status === 'unavailable' ? 'unavailable' : 'failed',
      passedCount: syn.status === 'passed' ? pyFiles.length : 0,
      failedCount: syn.status === 'passed' ? 0 : 1,
      output: `${syn.stdout}\n${syn.stderr}`,
      companyId,
      agentName,
      stageKey: 'qa_engineer',
    });
    results.push({ suite: 'python_py_compile', status: syn.status, exitCode: syn.exitCode, output: `${syn.stdout}\n${syn.stderr}`.trim() });
  }

  for (const tf of pyTests.slice(0, 5)) {
    const res = await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName,
      stageKey: 'qa_engineer',
      label: `Run unittest ${tf.relPath}`,
      binary: 'python3',
      args: ['-m', 'unittest', tf.relPath, '-v'],
    });
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const ran = combined.match(/Ran\s+(\d+)\s+test/);
    const ok = res.status === 'passed' && /\bOK\b/.test(combined);
    await recordTestResult({
      devProjectId,
      commandRunId: res.commandRunId,
      runType: 'unit',
      suiteName: tf.relPath,
      status: ok ? 'passed' : res.status === 'unavailable' ? 'unavailable' : 'failed',
      passedCount: ok && ran ? Number(ran[1]) : 0,
      failedCount: ok ? 0 : 1,
      output: combined,
      companyId,
      agentName,
      stageKey: 'qa_engineer',
    });
    results.push({ suite: tf.relPath, status: ok ? 'passed' : res.status, exitCode: res.exitCode, output: combined });
  }

  for (const nt of nodeTests.slice(0, 5)) {
    const res = await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName,
      stageKey: 'qa_engineer',
      label: `Run node --test ${nt.relPath}`,
      binary: 'node',
      args: ['--test', nt.relPath],
    });
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    await recordTestResult({
      devProjectId,
      commandRunId: res.commandRunId,
      runType: 'unit',
      suiteName: nt.relPath,
      status: res.status === 'passed' ? 'passed' : res.status === 'unavailable' ? 'unavailable' : 'failed',
      passedCount: res.status === 'passed' ? 1 : 0,
      failedCount: res.status === 'passed' ? 0 : 1,
      output: combined,
      companyId,
      agentName,
      stageKey: 'qa_engineer',
    });
    results.push({ suite: nt.relPath, status: res.status, exitCode: res.exitCode, output: combined });
  }

  const scan = runStaticSecurityScan(devProjectId);
  await recordTestResult({
    devProjectId,
    runType: 'security_scan',
    suiteName: 'static_security_scan',
    status: scan.status,
    passedCount: scan.scannedFiles,
    failedCount: scan.findings.filter((f) => f.severity === 'high').length,
    output: JSON.stringify(scan, null, 2),
    companyId,
    agentName,
    stageKey: 'security_engineer',
  });
  results.push({
    suite: 'static_security_scan',
    status: scan.status,
    exitCode: scan.status === 'passed' ? 0 : 1,
    output: `${scan.scannedFiles} files scanned, ${scan.findings.length} finding(s).`,
  });

  return {
    allPassed: results.every((r) => r.status === 'passed'),
    results,
    securityScan: scan,
  };
}

async function runSelfHealingDebugLoop(
  project: typeof devProjects.$inferSelect,
  qaStep: typeof devWorkflowSteps.$inferSelect,
): Promise<boolean> {
  for (let retry = 1; retry <= project.maxDebugRetries; retry++) {
    if (await isProjectPausedOrCancelled(project.id)) return false;

    const verify = await runProjectVerification(project.companyId, project.id, 'Self-Healing Verifier');
    if (verify.allPassed) {
      await emitDevEvent({
        companyId: project.companyId,
        devProjectId: project.id,
        eventType: 'debug',
        agentName: 'Self-Healing Verifier',
        stageKey: 'qa_engineer',
        summary: `All real verification checks passed on attempt #${retry}.`,
      });
      return true;
    }

    const failures = verify.results.filter((r) => r.status !== 'passed');
    await emitDevEvent({
      companyId: project.companyId,
      devProjectId: project.id,
      eventType: 'debug',
      agentName: 'Lucas Meyer',
      stageKey: 'qa_engineer',
      summary: `Debugging retry ${retry}/${project.maxDebugRetries}: fixing ${failures.map((f) => f.suite).join(', ')}`,
      payload: { failures: failures.map((f) => ({ suite: f.suite, status: f.status })) },
    });

    const failureText = failures
      .map((f) => `### ${f.suite} (status=${f.status}, exit=${f.exitCode})\n${f.output.slice(0, 4000)}`)
      .join('\n\n');

    await runUnifiedToolLoop({
      companyId: project.companyId,
      devProjectId: project.id,
      agentName: 'Lucas Meyer',
      operation: `self_heal:${retry}`,
      systemInstruction:
        'You are the Senior Debugging Engineer. Read the failing source/test files, diagnose the REAL root cause from the exact stderr/stdout provided, apply minimal surgical fixes using edit_file/write_file, and re-run the failing test command. Never fabricate passing results.',
      initialPrompt: `Verification failed on project "${project.name}". Fix the actual bugs in the workspace:\n\n${failureText}`,
      tools: getToolDeclarationsForRole('backend_developer'),
      maxTurns: 8,
      shouldAbort: () => isProjectPausedOrCancelled(project.id),
      executeTool: (name, args) =>
        executeAuthorizedTool(name, args, {
          companyId: project.companyId,
          devProjectId: project.id,
          stepId: qaStep.id,
          agentName: 'Lucas Meyer',
          roleKey: 'backend_developer',
        }),
    });
  }

  const finalCheck = await runProjectVerification(project.companyId, project.id, 'Self-Healing Final Check');
  return finalCheck.allPassed;
}

/**
 * Starts or resumes the persistent DAG autonomous product development workflow.
 * Runs asynchronously in the background so HTTP returns immediately while live events stream over WebSockets.
 */
export async function startDevProjectWorkflow(companyId: number, devProjectId: number): Promise<{ started: boolean; status: string }> {
  if (activeRunIds.has(devProjectId)) {
    return { started: false, status: 'running' };
  }

  const [project] = await db
    .select()
    .from(devProjects)
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .limit(1);
  if (!project) throw new Error('Dev project not found.');

  const providerCheck = await inspectAllExecutionProviders();
  const caps = detectExecutionCapabilities();
  if (!providerCheck.executionReady && caps.activeMode === 'unavailable') {
    const reason =
      'Code execution is blocked: no secure execution provider (Local Docker or Self-Hosted Worker) is available and ENABLE_LOCAL_SANDBOX is disabled. Open Infrastructure Setup to configure a local provider.';
    await db
      .update(devProjects)
      .set({ status: 'failed', errorMessage: reason, updatedAt: new Date() })
      .where(eq(devProjects.id, devProjectId));
    throw new Error(reason);
  }

  await db
    .update(devProjects)
    .set({ status: 'running', errorMessage: null, updatedAt: new Date() })
    .where(eq(devProjects.id, devProjectId));

  activeRunIds.add(devProjectId);
  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'running' });

  // Run detached with full error persistence
  void (async () => {
    try {
      while (true) {
        if (await isProjectPausedOrCancelled(devProjectId)) {
          break;
        }

        const [freshProj] = await db.select().from(devProjects).where(eq(devProjects.id, devProjectId)).limit(1);
        if (!freshProj || freshProj.status === 'cancelled' || freshProj.status === 'paused') break;

        const allSteps = await db
          .select()
          .from(devWorkflowSteps)
          .where(eq(devWorkflowSteps.devProjectId, devProjectId))
          .orderBy(asc(devWorkflowSteps.parallelGroup), asc(devWorkflowSteps.id));

        const doneKeys = new Set(
          allSteps
            .filter((s) => s.status === 'completed' || s.status === 'skipped')
            .map((s) => s.stageKey),
        );

        const readySteps = allSteps.filter(
          (s) =>
            s.status === 'pending' &&
            (s.dependsOnKeys ?? []).every((dep) => doneKeys.has(dep)),
        );

        if (readySteps.length === 0) {
          const anyFailed = allSteps.some((s) => s.status === 'failed');
          const finalStatus = anyFailed ? 'failed' : 'awaiting_approval';
          await db
            .update(devProjects)
            .set({
              status: finalStatus,
              currentStage: anyFailed ? 'failed' : 'founder_approval',
              updatedAt: new Date(),
            })
            .where(eq(devProjects.id, devProjectId));

          if (!anyFailed) {
            await emitDevEvent({
              companyId,
              devProjectId,
              eventType: 'approval',
              agentName: 'DevOps Agent',
              stageKey: 'devops',
              summary: 'Autonomous pipeline finished. Project is awaiting Founder review & deployment approval.',
            });
          }
          broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: finalStatus });
          break;
        }

        // Execute sequentially in low-memory mode to avoid RAM pressure, otherwise run ready parallel branch concurrently
        const hw = detectHardwareSummary();
        const outcomes: Array<{ status: string; errorMessage?: string }> = [];
        if (hw.activeProfile.sequentialAgents || readySteps.length === 1) {
          for (const st of readySteps) {
            const out = await runSingleStage(freshProj, st);
            outcomes.push(out);
            if (out.status === 'aborted' || out.status === 'failed') break;
          }
        } else {
          const batch = await Promise.all(readySteps.map((st) => runSingleStage(freshProj, st)));
          outcomes.push(...batch);
        }

        // If QA stage just ran and failed verification checks, invoke real self-healing debug loop
        const qaStage = readySteps.find((s) => s.stageKey === 'qa_engineer');
        if (qaStage && !outcomes.some((o) => o.status === 'aborted')) {
          const healed = await runSelfHealingDebugLoop(freshProj, qaStage);
          if (!healed) {
            await emitDevEvent({
              companyId,
              devProjectId,
              eventType: 'debug',
              agentName: 'CTO Escalation',
              stageKey: 'qa_engineer',
              summary: 'Unresolved test or syntax failures remain after max debug retries — escalated to Founder and CTO review.',
            });
          }
        }

        if (outcomes.some((o) => o.status === 'aborted')) {
          break;
        }
        if (outcomes.some((o) => o.status === 'failed')) {
          const firstErr = outcomes.find((o) => o.status === 'failed')?.errorMessage ?? 'Workflow step failed';
          await db
            .update(devProjects)
            .set({ status: 'failed', errorMessage: firstErr.slice(0, 1000), updatedAt: new Date() })
            .where(eq(devProjects.id, devProjectId));
          broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'failed' });
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db
        .update(devProjects)
        .set({ status: 'failed', errorMessage: msg.slice(0, 1000), updatedAt: new Date() })
        .where(eq(devProjects.id, devProjectId));
      await emitDevEvent({
        companyId,
        devProjectId,
        eventType: 'error',
        agentName: 'Orchestrator',
        summary: `Workflow crashed safely: ${msg.slice(0, 300)}`,
      });
      broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'failed' });
    } finally {
      activeRunIds.delete(devProjectId);
    }
  })();

  return { started: true, status: 'running' };
}

export async function pauseDevProject(companyId: number, devProjectId: number) {
  const [updated] = await db
    .update(devProjects)
    .set({ status: 'paused', updatedAt: new Date() })
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .returning();
  if (!updated) throw new Error('Dev project not found');
  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'stage',
    agentName: 'Founder',
    summary: 'Paused autonomous development workflow.',
  });
  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'paused' });
  return updated;
}

export async function cancelDevProject(companyId: number, devProjectId: number) {
  const [updated] = await db
    .update(devProjects)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .returning();
  if (!updated) throw new Error('Dev project not found');
  await db
    .update(devWorkflowSteps)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(devWorkflowSteps.devProjectId, devProjectId), eq(devWorkflowSteps.status, 'pending')));
  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'stage',
    agentName: 'Founder',
    summary: 'Cancelled autonomous development workflow.',
  });
  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'cancelled' });
  return updated;
}

export async function retryDevWorkflowStep(companyId: number, devProjectId: number, stageKey: string) {
  const [step] = await db
    .select()
    .from(devWorkflowSteps)
    .where(and(eq(devWorkflowSteps.devProjectId, devProjectId), eq(devWorkflowSteps.stageKey, stageKey)))
    .limit(1);
  if (!step) throw new Error(`Stage "${stageKey}" not found`);

  await db
    .update(devWorkflowSteps)
    .set({ status: 'pending', errorMessage: null, updatedAt: new Date() })
    .where(eq(devWorkflowSteps.id, step.id));

  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'debug',
    agentName: 'Founder',
    stageKey,
    summary: `Queued retry for stage: ${step.title}`,
  });

  return startDevProjectWorkflow(companyId, devProjectId);
}

export async function requestDeploymentApproval(companyId: number, devProjectId: number) {
  const [proj] = await db
    .select()
    .from(devProjects)
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .limit(1);
  if (!proj) throw new Error('Dev project not found');

  const tests = await db.select().from(devTestResults).where(eq(devTestResults.devProjectId, devProjectId));
  const files = await db.select().from(devFiles).where(eq(devFiles.devProjectId, devProjectId));
  const passed = tests.filter((t) => t.status === 'passed').length;
  const failed = tests.filter((t) => t.status === 'failed').length;

  const [approval] = await db
    .insert(approvals)
    .values({
      companyId,
      requestedByName: 'DevOps Agent',
      category: 'architecture',
      title: `Deploy release: ${proj.name}`,
      description: `Workspace: ${proj.workspaceRelPath} (${files.length} tracked files). Verification summary: ${passed} passed, ${failed} failed. Explicit Founder sign-off required before public deployment.`,
      status: 'pending',
    })
    .returning();

  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'approval',
    agentName: 'Founder',
    stageKey: 'devops',
    summary: `Deployment approval #${approval.id} queued for Founder sign-off.`,
    payload: { approvalId: approval.id },
  });

  return approval;
}

export { readWorkspaceFile, writeWorkspaceFile, startPreviewSession, checkPreviewHealth };
