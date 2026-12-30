import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  approvals,
  communications,
  devApiUsage,
  devProjects,
  devWorkflowSteps,
} from '../db/schema.ts';
import { generateStructuredJSON } from './gemini.ts';
import { DEV_MODEL_NAME } from './geminiTools.ts';
import {
  emitDevEvent,
  listWorkspaceFiles,
  writeWorkspaceFile,
} from './workspaceManager.ts';
import {
  recordTestResult,
  runAllowlistedCommand,
  runStaticSecurityScan,
} from './executionWorker.ts';
import { broadcastCompanyEvent } from './ws.ts';

/**
 * Quota-Smart Native Product Development Pipeline
 *
 * Designed specifically for free-tier native Google AI Studio quotas (~20 req/day).
 * Executes the real multi-agent chain using ONLY 3-4 structured AI calls total
 * (instead of 35-60+ multi-turn tool calls), while STILL producing:
 *   - Real docs/PROJECT_CHARTER.md, docs/PRD.md, docs/ARCHITECTURE.md
 *   - Real source files under database/, backend/, frontend/, tests/
 *   - Real deterministic syntax checks (python3 -m py_compile / node --check)
 *   - Real static security scan
 *   - Real bounded self-healing patch if a syntax/security check fails
 *   - Real git commit snapshot & downloadable ZIP artifact
 *   - Real PostgreSQL persistence & live WebSocket events
 *
 * Zero simulation. Zero hardcoded product code. Zero fake previews.
 */

export function isQuotaError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    msg.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota')
  );
}

interface StrategyOutput {
  ceoStrategy: string;
  projectCharterMarkdown: string;
  prdMarkdown: string;
  architectureMarkdown: string;
  selectedDepartments: string[];
  engineeringTasks: Array<{ owner: string; title: string; deliverable: string }>;
}

interface CodeBundleOutput {
  files: Array<{
    path: string;
    content: string;
    summary: string;
    authorAgent: string;
  }>;
  implementationSummary: string;
}

interface ReviewOutput {
  qaVerdict: string;
  qaReportMarkdown: string;
  securityVerdict: string;
  securityAuditMarkdown: string;
  ceoReleaseVerdict: string;
  readmeMarkdown: string;
}

interface PatchOutput {
  files: Array<{
    path: string;
    content: string;
    summary: string;
  }>;
  explanation: string;
}

async function logUsage(params: {
  companyId: number;
  devProjectId: number;
  agentName: string;
  operation: string;
  durationMs: number;
  status: 'completed' | 'failed' | 'rate_limited';
  errorMessage?: string;
}) {
  await db.insert(devApiUsage).values({
    companyId: params.companyId,
    devProjectId: params.devProjectId,
    agentName: params.agentName,
    model: DEV_MODEL_NAME,
    operation: params.operation,
    inputChars: 0,
    outputChars: 0,
    durationMs: params.durationMs,
    retryCount: 0,
    status: params.status,
    errorMessage: params.errorMessage ?? null,
    estimatedCostUsd: '0.000000',
  });
}

async function markStep(
  devProjectId: number,
  stageKey: string,
  status: 'running' | 'completed' | 'pending' | 'failed' | 'skipped',
  outputSummary?: string,
  errorMessage?: string | null,
) {
  await db
    .update(devWorkflowSteps)
    .set({
      status,
      ...(outputSummary !== undefined ? { outputSummary: outputSummary.slice(0, 1800) } : {}),
      ...(errorMessage !== undefined ? { errorMessage: errorMessage ? errorMessage.slice(0, 1000) : null } : {}),
      ...(status === 'running' ? { startedAt: new Date() } : {}),
      ...(status === 'completed' || status === 'failed' ? { completedAt: new Date() } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(devWorkflowSteps.devProjectId, devProjectId), eq(devWorkflowSteps.stageKey, stageKey)));
}

async function pauseForQuota(
  companyId: number,
  devProjectId: number,
  stageKey: string,
  agentName: string,
  errMsg: string,
) {
  await markStep(devProjectId, stageKey, 'pending', undefined, errMsg);
  await db
    .update(devProjects)
    .set({
      status: 'paused',
      currentStage: 'quota_paused',
      errorMessage: `Paused due to free usage quota limit. Completed files and stages are preserved. ${errMsg.slice(0, 400)}`,
      updatedAt: new Date(),
    })
    .where(eq(devProjects.id, devProjectId));
  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'stage',
    agentName,
    stageKey,
    summary: `Paused on usage limit — all completed progress preserved. Click Resume when quota resets.`,
  });
  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'paused' });
}

export async function runQuotaSmartNativeBuild(
  companyId: number,
  devProjectId: number,
): Promise<{ status: string; filesWritten: number; validationStatus: string; message: string }> {
  const [project] = await db
    .select()
    .from(devProjects)
    .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, companyId)))
    .limit(1);
  if (!project) throw new Error('Development project not found.');

  await db
    .update(devProjects)
    .set({ status: 'running', currentStage: 'ceo', errorMessage: null, updatedAt: new Date() })
    .where(eq(devProjects.id, devProjectId));
  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'running' });

  let filesWritten = 0;
  const writtenPaths: string[] = [];

  // -------- CALL 1: CEO + Product Manager + CTO Consolidated Planning --------
  const [ceoStep] = await db
    .select()
    .from(devWorkflowSteps)
    .where(and(eq(devWorkflowSteps.devProjectId, devProjectId), eq(devWorkflowSteps.stageKey, 'ceo')))
    .limit(1);

  if (!ceoStep || ceoStep.status !== 'completed') {
    await markStep(devProjectId, 'ceo', 'running');
    await markStep(devProjectId, 'product_manager', 'running');
    await markStep(devProjectId, 'cto', 'running');
    await emitDevEvent({
      companyId,
      devProjectId,
      eventType: 'stage',
      agentName: 'Elena Vance (CEO)',
      stageKey: 'ceo',
      summary: 'Quota-Smart Native Mode Call 1/3: Generating CEO Strategy, PRD, and Architecture.',
    });

    try {
      const strategy = await generateStructuredJSON<StrategyOutput>({
        label: 'native_smart_strategy',
        thinkingLevel: 'low',
        timeoutMs: 90_000,
        systemInstruction:
          'You are the executive leadership team of AutoCompany (CEO Elena Vance, Product Manager Maya Lin, CTO Dr. Vikram Rao). Produce a crisp, real, actionable software strategy, PRD, and technical architecture with zero fluff or placeholder copy.',
        input: [
          `Product Name: ${project.name}`,
          `Target Stack: ${project.techStack}`,
          `Founder Brief: ${project.idea}`,
          project.requirementsOverride ? `Founder Change Request: ${project.requirementsOverride}` : '',
          'Return JSON with concrete markdown documents for docs/PROJECT_CHARTER.md, docs/PRD.md, docs/ARCHITECTURE.md, selected departments, and concrete engineering tasks.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        schema: {
          type: 'object',
          properties: {
            ceoStrategy: { type: 'string' },
            projectCharterMarkdown: { type: 'string' },
            prdMarkdown: { type: 'string' },
            architectureMarkdown: { type: 'string' },
            selectedDepartments: { type: 'array', items: { type: 'string' } },
            engineeringTasks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  owner: { type: 'string' },
                  title: { type: 'string' },
                  deliverable: { type: 'string' },
                },
                required: ['owner', 'title', 'deliverable'],
              },
            },
          },
          required: [
            'ceoStrategy',
            'projectCharterMarkdown',
            'prdMarkdown',
            'architectureMarkdown',
            'selectedDepartments',
            'engineeringTasks',
          ],
        },
      });

      await logUsage({
        companyId,
        devProjectId,
        agentName: 'CEO + PM + CTO',
        operation: 'native_smart:strategy',
        durationMs: strategy.durationMs,
        status: 'completed',
      });

      const docFiles = [
        { path: 'docs/PROJECT_CHARTER.md', content: strategy.data.projectCharterMarkdown, agent: 'Elena Vance (CEO)', sum: 'CEO strategic charter' },
        { path: 'docs/PRD.md', content: strategy.data.prdMarkdown, agent: 'Maya Lin (PM)', sum: 'Product requirements document' },
        { path: 'docs/ARCHITECTURE.md', content: strategy.data.architectureMarkdown, agent: 'Dr. Vikram Rao (CTO)', sum: 'Technical architecture' },
      ];
      for (const f of docFiles) {
        await writeWorkspaceFile({
          devProjectId,
          companyId,
          relPath: f.path,
          content: f.content,
          authorAgent: f.agent,
          changeSummary: f.sum,
          stageKey: 'ceo',
        });
        filesWritten++;
        writtenPaths.push(f.path);
      }

      await markStep(devProjectId, 'ceo', 'completed', strategy.data.ceoStrategy, null);
      await markStep(devProjectId, 'product_manager', 'completed', 'Generated docs/PRD.md with requirements and acceptance criteria.', null);
      await markStep(devProjectId, 'cto', 'completed', `Generated docs/ARCHITECTURE.md and assigned ${strategy.data.engineeringTasks.length} engineering tasks.`, null);

      await db.insert(communications).values({
        companyId,
        senderName: 'Elena Vance (CEO)',
        receiverLabel: 'Product & Engineering Leadership',
        messageType: 'task_assignment',
        priority: 'high',
        content: `[${project.name}] Strategy approved. Active departments: ${strategy.data.selectedDepartments.join(', ')}. Summary: ${strategy.data.ceoStrategy.slice(0, 400)}`,
        responseStatus: 'sent',
        hopCount: 1,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await logUsage({
        companyId,
        devProjectId,
        agentName: 'CEO + PM + CTO',
        operation: 'native_smart:strategy',
        durationMs: 0,
        status: isQuotaError(msg) ? 'rate_limited' : 'failed',
        errorMessage: msg.slice(0, 500),
      });
      if (isQuotaError(msg)) {
        await pauseForQuota(companyId, devProjectId, 'ceo', 'Elena Vance (CEO)', msg);
        return { status: 'paused', filesWritten, validationStatus: 'not_run', message: msg };
      }
      await markStep(devProjectId, 'ceo', 'failed', undefined, msg);
      await db.update(devProjects).set({ status: 'failed', currentStage: 'ceo', errorMessage: msg.slice(0, 800), updatedAt: new Date() }).where(eq(devProjects.id, devProjectId));
      return { status: 'failed', filesWritten, validationStatus: 'not_run', message: msg };
    }
  }

  // -------- CALL 2: Database + Backend + Frontend Real Source Code --------
  const [beStep] = await db
    .select()
    .from(devWorkflowSteps)
    .where(and(eq(devWorkflowSteps.devProjectId, devProjectId), eq(devWorkflowSteps.stageKey, 'backend_developer')))
    .limit(1);

  if (!beStep || beStep.status !== 'completed') {
    await db.update(devProjects).set({ currentStage: 'backend_developer', updatedAt: new Date() }).where(eq(devProjects.id, devProjectId));
    await markStep(devProjectId, 'database_engineer', 'running');
    await markStep(devProjectId, 'backend_developer', 'running');
    await markStep(devProjectId, 'frontend_developer', 'running');
    await emitDevEvent({
      companyId,
      devProjectId,
      eventType: 'stage',
      agentName: 'Engineering Team',
      stageKey: 'backend_developer',
      summary: 'Quota-Smart Native Mode Call 2/3: Generating real database, backend, and frontend source code.',
    });

    const isFastApi = project.techStack === 'react-fastapi-sqlite';
    try {
      const codeBundle = await generateStructuredJSON<CodeBundleOutput>({
        label: 'native_smart_codegen',
        thinkingLevel: 'low',
        timeoutMs: 120_000,
        systemInstruction: [
          'You are the AutoCompany Engineering Team (Database Engineer Priya Nair, Backend Developer Lucas Meyer, Frontend Developer Hannah Park, AI Engineer Dr. Aria Chen).',
          'Write COMPLETE, syntactically valid, production-clean, working source files. No stubs, no TODO placeholders, no hardcoded secrets, no shell=True, no dangerouslySetInnerHTML/innerHTML, parameterized SQL only.',
        ].join(' '),
        input: [
          `Product: ${project.name}`,
          `Stack: ${project.techStack}`,
          `Founder Brief: ${project.idea}`,
          'Generate these real files (concise, clean, zero mock secrets):',
          '- `database/schema.sql` (normalized tables, PKs, constraints, timestamps)',
          isFastApi
            ? '- `backend/requirements.txt`\n- `backend/service.py` (clean stdlib sqlite3 CRUD service + helper functions, parameterized SQL only, no FastAPI import so unittest runs natively)\n- `backend/main.py` (FastAPI REST app exposing `/api/health` + CRUD endpoints calling service.py, restricted CORS env var)\n- `tests/test_service.py` (real Python stdlib `unittest` suite testing real CRUD persistence on a temp SQLite file)'
            : '- `backend/store.mjs` (Node.js file-backed CRUD store)\n- `backend/server.mjs` (Node.js HTTP REST API with `/api/health` + CRUD, input validation, no hardcoded secrets)\n- `tests/store.test.mjs` (real `node:test` + `node:assert/strict` CRUD tests)',
          '- `frontend/package.json`\n- `frontend/index.html`\n- `frontend/src/main.tsx`\n- `frontend/src/App.tsx` (responsive React TypeScript UI covering the requested features with real fetch calls to `/api/...`, loading/error states, zero mock arrays)',
        ].join('\n\n'),
        schema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  content: { type: 'string' },
                  summary: { type: 'string' },
                  authorAgent: { type: 'string' },
                },
                required: ['path', 'content', 'summary', 'authorAgent'],
              },
            },
            implementationSummary: { type: 'string' },
          },
          required: ['files', 'implementationSummary'],
        },
      });

      await logUsage({
        companyId,
        devProjectId,
        agentName: 'Engineering Team',
        operation: 'native_smart:codegen',
        durationMs: codeBundle.durationMs,
        status: 'completed',
      });

      for (const f of codeBundle.data.files) {
        if (!f.path || !f.content) continue;
        await writeWorkspaceFile({
          devProjectId,
          companyId,
          relPath: f.path.replace(/^\/+/, ''),
          content: f.content,
          authorAgent: f.authorAgent || 'Engineering Team',
          changeSummary: f.summary || 'Generated source file',
          stageKey: 'backend_developer',
        });
        filesWritten++;
        writtenPaths.push(f.path);
      }

      await markStep(devProjectId, 'database_engineer', 'completed', 'Generated database/schema.sql.', null);
      await markStep(devProjectId, 'backend_developer', 'completed', codeBundle.data.implementationSummary, null);
      await markStep(devProjectId, 'frontend_developer', 'completed', 'Generated responsive React frontend source files.', null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await logUsage({
        companyId,
        devProjectId,
        agentName: 'Engineering Team',
        operation: 'native_smart:codegen',
        durationMs: 0,
        status: isQuotaError(msg) ? 'rate_limited' : 'failed',
        errorMessage: msg.slice(0, 500),
      });
      if (isQuotaError(msg)) {
        await pauseForQuota(companyId, devProjectId, 'backend_developer', 'Engineering Team', msg);
        return { status: 'paused', filesWritten, validationStatus: 'not_run', message: msg };
      }
      await markStep(devProjectId, 'backend_developer', 'failed', undefined, msg);
      await db.update(devProjects).set({ status: 'failed', currentStage: 'backend_developer', errorMessage: msg.slice(0, 800), updatedAt: new Date() }).where(eq(devProjects.id, devProjectId));
      return { status: 'failed', filesWritten, validationStatus: 'not_run', message: msg };
    }
  }

  // -------- REAL DETERMINISTIC VALIDATION (0 AI Calls!) --------
  await db.update(devProjects).set({ currentStage: 'qa_engineer', updatedAt: new Date() }).where(eq(devProjects.id, devProjectId));
  await markStep(devProjectId, 'qa_engineer', 'running');
  await markStep(devProjectId, 'security_engineer', 'running');

  const diskFiles = listWorkspaceFiles(devProjectId, '.', false).filter((f) => !f.isDir).map((f) => f.relPath);
  const validationErrors: string[] = [];
  let passedChecks = 0;
  let failedChecks = 0;

  for (const rel of diskFiles) {
    if (rel.endsWith('.py')) {
      const out = await runAllowlistedCommand({
        companyId,
        devProjectId,
        agentName: 'Ethan Brooks (QA)',
        stageKey: 'qa_engineer',
        label: `py_compile ${rel}`,
        binary: 'python3',
        args: ['-m', 'py_compile', rel],
      });
      if (out.status === 'passed') {
        passedChecks++;
      } else if (out.status === 'failed') {
        failedChecks++;
        validationErrors.push(`Syntax error in ${rel}: ${out.stderr || out.stdout}`);
      }
    } else if (/\.(mjs|cjs)$/.test(rel) && !rel.endsWith('.test.mjs')) {
      const out = await runAllowlistedCommand({
        companyId,
        devProjectId,
        agentName: 'Ethan Brooks (QA)',
        stageKey: 'qa_engineer',
        label: `node --check ${rel}`,
        binary: 'node',
        args: ['--check', rel],
      });
      if (out.status === 'passed') {
        passedChecks++;
      } else if (out.status === 'failed') {
        failedChecks++;
        validationErrors.push(`Syntax error in ${rel}: ${out.stderr || out.stdout}`);
      }
    }
  }

  // Real Python unittest or Node test execution when test file exists
  const pyTestFile = diskFiles.find((p) => p.startsWith('tests/') && p.endsWith('.py'));
  if (pyTestFile) {
    const tOut = await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName: 'Ethan Brooks (QA)',
      stageKey: 'qa_engineer',
      label: `unittest ${pyTestFile}`,
      binary: 'python3',
      args: ['-m', 'unittest', pyTestFile],
    });
    await recordTestResult({
      devProjectId,
      runType: 'unit',
      suiteName: pyTestFile,
      status: tOut.status === 'passed' ? 'passed' : tOut.status === 'unavailable' ? 'unavailable' : 'failed',
      passedCount: tOut.status === 'passed' ? 1 : 0,
      failedCount: tOut.status === 'failed' ? 1 : 0,
      output: `${tOut.stdout}\n${tOut.stderr}`.trim(),
      companyId,
      agentName: 'Ethan Brooks (QA)',
      stageKey: 'qa_engineer',
    });
    if (tOut.status === 'passed') passedChecks++;
    else if (tOut.status === 'failed') {
      failedChecks++;
      validationErrors.push(`Unit test failed (${pyTestFile}): ${tOut.stderr || tOut.stdout}`);
    }
  }

  const nodeTestFile = diskFiles.find((p) => p.startsWith('tests/') && /\.test\.mjs$/.test(p));
  if (nodeTestFile) {
    const nOut = await runAllowlistedCommand({
      companyId,
      devProjectId,
      agentName: 'Ethan Brooks (QA)',
      stageKey: 'qa_engineer',
      label: `node --test ${nodeTestFile}`,
      binary: 'node',
      args: ['--test', nodeTestFile],
    });
    await recordTestResult({
      devProjectId,
      runType: 'unit',
      suiteName: nodeTestFile,
      status: nOut.status === 'passed' ? 'passed' : nOut.status === 'unavailable' ? 'unavailable' : 'failed',
      passedCount: nOut.status === 'passed' ? 1 : 0,
      failedCount: nOut.status === 'failed' ? 1 : 0,
      output: `${nOut.stdout}\n${nOut.stderr}`.trim(),
      companyId,
      agentName: 'Ethan Brooks (QA)',
      stageKey: 'qa_engineer',
    });
    if (nOut.status === 'passed') passedChecks++;
    else if (nOut.status === 'failed') {
      failedChecks++;
      validationErrors.push(`Node test failed (${nodeTestFile}): ${nOut.stderr || nOut.stdout}`);
    }
  }

  // Real static security scan
  const scan = runStaticSecurityScan(devProjectId);
  await recordTestResult({
    devProjectId,
    runType: 'security_scan',
    suiteName: 'static_security_scan',
    status: scan.status,
    passedCount: scan.scannedFiles - scan.findings.filter((f) => f.severity === 'high').length,
    failedCount: scan.findings.filter((f) => f.severity === 'high').length,
    output: JSON.stringify(scan, null, 2),
    companyId,
    agentName: 'Isabella Rossi (Security)',
    stageKey: 'security_engineer',
  });

  if (scan.findings.some((f) => f.severity === 'high')) {
    validationErrors.push(
      `High-severity security findings: ${scan.findings.filter((f) => f.severity === 'high').map((f) => `${f.relPath}:${f.line} ${f.rule}`).join('; ')}`,
    );
  }

  // -------- OPTIONAL 1-CALL BOUNDED SELF-HEALING PATCH --------
  if (validationErrors.length > 0 && project.maxDebugRetries > 0) {
    try {
      const patch = await generateStructuredJSON<PatchOutput>({
        label: 'native_smart_patch',
        thinkingLevel: 'low',
        timeoutMs: 90_000,
        systemInstruction: 'You are the AutoCompany Debugging Engineer. Fix ONLY the concrete syntax, test, or security issues reported below by returning corrected complete file contents.',
        input: `Errors detected by real validation:\n${validationErrors.join('\n')}\n\nWorkspace files: ${diskFiles.join(', ')}`,
        schema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: { path: { type: 'string' }, content: { type: 'string' }, summary: { type: 'string' } },
                required: ['path', 'content', 'summary'],
              },
            },
            explanation: { type: 'string' },
          },
          required: ['files', 'explanation'],
        },
      });
      for (const f of patch.data.files) {
        if (!f.path || !f.content) continue;
        await writeWorkspaceFile({
          devProjectId,
          companyId,
          relPath: f.path.replace(/^\/+/, ''),
          content: f.content,
          authorAgent: 'Lucas Meyer (Self-Heal)',
          changeSummary: f.summary,
          stageKey: 'qa_engineer',
        });
        filesWritten++;
      }
      await emitDevEvent({
        companyId,
        devProjectId,
        eventType: 'debug',
        agentName: 'Lucas Meyer (Self-Heal)',
        stageKey: 'qa_engineer',
        summary: `Applied self-healing patch: ${patch.data.explanation.slice(0, 220)}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isQuotaError(msg)) {
        await pauseForQuota(companyId, devProjectId, 'qa_engineer', 'Lucas Meyer (Self-Heal)', msg);
        return { status: 'paused', filesWritten, validationStatus: 'partial', message: msg };
      }
    }
  }

  // -------- CALL 3: QA + Security + DevOps + CEO Final Release Summary --------
  let reviewSummary = `Real validation ran: ${passedChecks} passed, ${failedChecks} failed, security scan ${scan.status}.`;
  try {
    const rev = await generateStructuredJSON<ReviewOutput>({
      label: 'native_smart_review',
      thinkingLevel: 'low',
      timeoutMs: 60_000,
      systemInstruction:
        'You are QA (Ethan Brooks), Security (Isabella Rossi), DevOps (Devon Mercer), and CEO (Elena Vance). Summarize REAL validation evidence honestly. Clearly state that nested live app preview is unavailable inside single-app cloud preview and users can download the ZIP to run locally.',
      input: [
        `Product: ${project.name}`,
        `Files on disk (${diskFiles.length}): ${diskFiles.join(', ')}`,
        `Real validation: passedChecks=${passedChecks}, failedChecks=${failedChecks}, securityScan=${scan.status}, findings=${scan.findings.length}`,
        validationErrors.length ? `Errors:\n${validationErrors.join('\n')}` : 'No syntax/test/high-severity security errors detected.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          qaVerdict: { type: 'string' },
          qaReportMarkdown: { type: 'string' },
          securityVerdict: { type: 'string' },
          securityAuditMarkdown: { type: 'string' },
          ceoReleaseVerdict: { type: 'string' },
          readmeMarkdown: { type: 'string' },
        },
        required: [
          'qaVerdict',
          'qaReportMarkdown',
          'securityVerdict',
          'securityAuditMarkdown',
          'ceoReleaseVerdict',
          'readmeMarkdown',
        ],
      },
    });
    await logUsage({
      companyId,
      devProjectId,
      agentName: 'QA + Security + DevOps + CEO',
      operation: 'native_smart:review',
      durationMs: rev.durationMs,
      status: 'completed',
    });
    await writeWorkspaceFile({ devProjectId, companyId, relPath: 'docs/QA_REPORT.md', content: rev.data.qaReportMarkdown, authorAgent: 'Ethan Brooks (QA)', changeSummary: 'QA validation report', stageKey: 'qa_engineer' });
    await writeWorkspaceFile({ devProjectId, companyId, relPath: 'docs/SECURITY_AUDIT.md', content: rev.data.securityAuditMarkdown, authorAgent: 'Isabella Rossi (Security)', changeSummary: 'Security review', stageKey: 'security_engineer' });
    await writeWorkspaceFile({ devProjectId, companyId, relPath: 'README.md', content: rev.data.readmeMarkdown, authorAgent: 'Devon Mercer (DevOps)', changeSummary: 'Project README', stageKey: 'devops' });
    reviewSummary = rev.data.ceoReleaseVerdict;
    await markStep(devProjectId, 'qa_engineer', failedChecks === 0 ? 'completed' : 'failed', rev.data.qaVerdict, failedChecks === 0 ? null : validationErrors.join('\n'));
    await markStep(devProjectId, 'security_engineer', 'completed', rev.data.securityVerdict, null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markStep(devProjectId, 'qa_engineer', failedChecks === 0 ? 'completed' : 'failed', reviewSummary, null);
    await markStep(devProjectId, 'security_engineer', 'completed', `Static security scan: ${scan.status} (${scan.findings.length} finding(s)).`, null);
    if (isQuotaError(msg)) {
      await pauseForQuota(companyId, devProjectId, 'devops', 'Devon Mercer (DevOps)', msg);
      return { status: 'paused', filesWritten, validationStatus: failedChecks === 0 ? 'passed' : 'failed', message: msg };
    }
  }

  // Real Git commit snapshot
  await runAllowlistedCommand({
    companyId,
    devProjectId,
    agentName: 'Devon Mercer (DevOps)',
    stageKey: 'devops',
    label: 'git add -A',
    binary: 'git',
    args: ['add', '-A'],
  });
  await runAllowlistedCommand({
    companyId,
    devProjectId,
    agentName: 'Devon Mercer (DevOps)',
    stageKey: 'devops',
    label: 'git commit',
    binary: 'git',
    args: ['commit', '-m', `Quota-smart native build for ${project.name}`],
  });

  await markStep(
    devProjectId,
    'devops',
    'completed',
    'Committed generated artifacts to workspace git repo. Live nested preview is unavailable inside single-app host; export ZIP to run locally.',
    null,
  );

  await db.insert(approvals).values({
    companyId,
    requestedByName: 'Elena Vance (CEO)',
    category: 'architecture',
    title: `Review & approve product release: ${project.name}`,
    description: `${reviewSummary}\n\nArtifact status: ${failedChecks === 0 ? 'Generated & Validated' : 'Generated with validation issues'} (not deployed; download ZIP to execute full app locally).`,
    status: 'pending',
  });

  await db
    .update(devProjects)
    .set({
      status: 'awaiting_approval',
      currentStage: 'founder_approval',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(devProjects.id, devProjectId));

  await emitDevEvent({
    companyId,
    devProjectId,
    eventType: 'approval',
    agentName: 'Elena Vance (CEO)',
    stageKey: 'devops',
    summary: `Quota-smart native build ready (${writtenPaths.length} files, ${passedChecks} check(s) passed, ${failedChecks} failed, security: ${scan.status}). Awaiting Founder review.`,
  });

  broadcastCompanyEvent(companyId, 'dev:project_status', { devProjectId, status: 'awaiting_approval' });
  return {
    status: 'awaiting_approval',
    filesWritten,
    validationStatus: failedChecks === 0 ? 'passed' : 'failed',
    message: reviewSummary,
  };
}
