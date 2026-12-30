import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  agents,
  approvals,
  communications,
  companies,
  departments,
  devFiles,
  devProjects,
  devTestResults,
  knowledgeDocs,
  tasks,
} from '../db/schema.ts';
import {
  detectExecutionCapabilities,
  recordTestResult,
  runAllowlistedCommand,
  runStaticSecurityScan,
} from './executionWorker.ts';
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  emitDevEvent,
} from './workspaceManager.ts';
import { buildZipBuffer } from './zipBuilder.ts';
import { DEFAULT_FREE_TIER_LIMITS, type AgentActionRequest } from './agentActionProtocol.ts';

export type Phase4RoleKey =
  | 'ceo'
  | 'coo'
  | 'product_manager'
  | 'cto'
  | 'backend_developer'
  | 'frontend_developer'
  | 'database_engineer'
  | 'ai_engineer'
  | 'qa_engineer'
  | 'security_engineer'
  | 'devops'
  | 'technical_writer';

export interface Phase4ToolContext {
  companyId: number;
  devProjectId: number;
  agentId: string;
  agentName: string;
  roleKey: Phase4RoleKey;
  taskId: string;
  modelCallsUsed: number;
  maxModelCalls: number;
}

export interface Phase4ToolSpec {
  name: string;
  category: 'company' | 'project' | 'communication' | 'artifact' | 'validation' | 'governance';
  description: string;
  allowedRoles: Phase4RoleKey[];
  approvalRequired?: boolean;
  zodSchema: z.ZodTypeAny;
  handler: (args: Record<string, unknown>, ctx: Phase4ToolContext) => Promise<Record<string, unknown>>;
}

const ALL_ROLES: Phase4RoleKey[] = [
  'ceo',
  'coo',
  'product_manager',
  'cto',
  'backend_developer',
  'frontend_developer',
  'database_engineer',
  'ai_engineer',
  'qa_engineer',
  'security_engineer',
  'devops',
  'technical_writer',
];

const LEAD_ROLES: Phase4RoleKey[] = ['ceo', 'coo', 'product_manager', 'cto', 'qa_engineer', 'security_engineer', 'devops'];
const WRITE_ROLES: Phase4RoleKey[] = [
  'product_manager',
  'cto',
  'backend_developer',
  'frontend_developer',
  'database_engineer',
  'ai_engineer',
  'qa_engineer',
  'security_engineer',
  'devops',
  'technical_writer',
];

export const PHASE4_TOOLS: Phase4ToolSpec[] = [
  // ---- Company Tools ----
  {
    name: 'get_company_context',
    category: 'company',
    description: 'Read company charter, industry, objectives, and governance preferences.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const [c] = await db.select().from(companies).where(eq(companies.id, ctx.companyId)).limit(1);
      if (!c) return { error: 'Company not found' };
      return { id: c.id, name: c.name, industry: c.industry, objectives: c.objectives, governance: c.operationalPreferences, status: c.workflowStatus };
    },
  },
  {
    name: 'list_departments',
    category: 'company',
    description: 'List active departments inside the current company.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(departments).where(eq(departments.companyId, ctx.companyId)).limit(30);
      return { departments: rows.map((d) => ({ id: d.id, name: d.name, code: d.code, objectives: d.objectives })) };
    },
  },
  {
    name: 'list_agents',
    category: 'company',
    description: 'List AI agents in the current company.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(agents).where(eq(agents.companyId, ctx.companyId)).limit(60);
      return { agents: rows.map((a) => ({ id: a.id, name: a.name, designation: a.designation, tier: a.tier, status: a.status })) };
    },
  },
  {
    name: 'get_agent_capabilities',
    category: 'company',
    description: 'Inspect authorized tools and runtime capabilities for the calling agent.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const tools = PHASE4_TOOLS.filter((t) => t.allowedRoles.includes(ctx.roleKey)).map((t) => t.name);
      return { roleKey: ctx.roleKey, authorizedTools: tools, runtimeCapabilities: detectExecutionCapabilities() };
    },
  },
  {
    name: 'get_agent_status',
    category: 'company',
    description: 'Check current status and task assignment of agents in the company.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(agents).where(eq(agents.companyId, ctx.companyId)).limit(40);
      return { active: rows.filter((a) => a.status === 'active').length, busy: rows.filter((a) => a.status === 'busy').length, total: rows.length };
    },
  },
  {
    name: 'get_company_memory',
    category: 'company',
    description: 'Retrieve bounded relevant knowledge documents from company memory.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ limit: z.number().int().min(1).max(15).optional() }),
    handler: async (args, ctx) => {
      const rows = await db
        .select()
        .from(knowledgeDocs)
        .where(eq(knowledgeDocs.companyId, ctx.companyId))
        .orderBy(desc(knowledgeDocs.createdAt))
        .limit(Number(args['limit'] ?? 8));
      return { docs: rows.map((r) => ({ id: r.id, docType: r.docType, title: r.title, excerpt: r.content.slice(0, 400) })) };
    },
  },

  // ---- Project Tools ----
  {
    name: 'create_project',
    category: 'project',
    description: 'Register a new project workspace.',
    allowedRoles: ['ceo', 'cto', 'product_manager'],
    zodSchema: z.object({ name: z.string().min(2).max(120), idea: z.string().min(5).max(3000) }),
    handler: async (args, ctx) => {
      const [existing] = await db.select().from(devProjects).where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId))).limit(1);
      return { devProjectId: existing?.id ?? ctx.devProjectId, name: String(args['name']), status: existing?.status ?? 'active' };
    },
  },
  {
    name: 'get_project',
    category: 'project',
    description: 'Read current project status, stage, and metadata.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const [p] = await db.select().from(devProjects).where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId))).limit(1);
      if (!p) return { error: 'Project not found' };
      return { id: p.id, name: p.name, status: p.status, currentStage: p.currentStage, techStack: p.techStack, previewStatus: p.previewStatus };
    },
  },
  {
    name: 'update_project',
    category: 'project',
    description: 'Update current project stage metadata.',
    allowedRoles: LEAD_ROLES,
    zodSchema: z.object({ currentStage: z.string().min(2).max(80) }),
    handler: async (args, ctx) => {
      await db
        .update(devProjects)
        .set({ currentStage: String(args['currentStage']), updatedAt: new Date() })
        .where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId)));
      return { updated: true, currentStage: args['currentStage'] };
    },
  },
  {
    name: 'create_milestone',
    category: 'project',
    description: 'Record a project milestone inside the event log.',
    allowedRoles: LEAD_ROLES,
    zodSchema: z.object({ title: z.string().min(2).max(160) }),
    handler: async (args, ctx) => {
      await emitDevEvent({ companyId: ctx.companyId, devProjectId: ctx.devProjectId, eventType: 'stage', agentName: ctx.agentName, stageKey: ctx.roleKey, summary: `Milestone: ${String(args['title'])}` });
      return { milestone: args['title'] };
    },
  },
  {
    name: 'create_task',
    category: 'project',
    description: 'Create a tracked engineering or product task in PostgreSQL.',
    allowedRoles: LEAD_ROLES,
    zodSchema: z.object({ title: z.string().min(2).max(200), description: z.string().max(2000).optional(), priority: z.enum(['low', 'medium', 'high', 'critical']).optional() }),
    handler: async (args, ctx) => {
      const [row] = await db
        .insert(tasks)
        .values({
          companyId: ctx.companyId,
          title: String(args['title']),
          description: String(args['description'] ?? ''),
          status: 'pending',
          priority: (args['priority'] as 'low' | 'medium' | 'high' | 'critical') ?? 'high',
        })
        .returning();
      return { taskId: row.id, title: row.title, status: row.status };
    },
  },
  {
    name: 'assign_task',
    category: 'project',
    description: 'Assign an existing company task to an operational status.',
    allowedRoles: LEAD_ROLES,
    zodSchema: z.object({ taskId: z.number().int().positive(), status: z.enum(['assigned', 'in_progress', 'under_review', 'completed', 'blocked']).optional() }),
    handler: async (args, ctx) => {
      await db
        .update(tasks)
        .set({ status: (args['status'] as 'assigned') ?? 'assigned', updatedAt: new Date() })
        .where(and(eq(tasks.id, Number(args['taskId'])), eq(tasks.companyId, ctx.companyId)));
      return { taskId: args['taskId'], status: args['status'] ?? 'assigned' };
    },
  },
  {
    name: 'get_task_status',
    category: 'project',
    description: 'Fetch current company task statuses.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(tasks).where(eq(tasks.companyId, ctx.companyId)).orderBy(desc(tasks.updatedAt)).limit(25);
      return { tasks: rows.map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority })) };
    },
  },
  {
    name: 'get_task_dependencies',
    category: 'project',
    description: 'Inspect execution dependency order for the active project.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async () => ({
      order: ['ceo', 'product_manager', 'cto', 'database_engineer', 'frontend_developer', 'backend_developer', 'qa_engineer', 'security_engineer', 'devops', 'technical_writer'],
    }),
  },

  // ---- Communication Tools ----
  {
    name: 'send_agent_message',
    category: 'communication',
    description: 'Persist a real structured agent-to-agent message.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ receiverLabel: z.string().min(2).max(120), messageType: z.enum(['task_assignment', 'task_completion', 'progress_update', 'issue_report', 'cross_department_request', 'escalation']), content: z.string().min(2).max(3000) }),
    handler: async (args, ctx) => {
      const [row] = await db
        .insert(communications)
        .values({
          companyId: ctx.companyId,
          senderName: ctx.agentName,
          receiverLabel: String(args['receiverLabel']),
          messageType: args['messageType'] as 'progress_update',
          priority: 'medium',
          content: String(args['content']),
          responseStatus: 'sent',
          hopCount: 1,
        })
        .returning();
      return { messageId: row.id };
    },
  },
  {
    name: 'request_agent_report',
    category: 'communication',
    description: 'Log a structured report request to another department or agent.',
    allowedRoles: LEAD_ROLES,
    zodSchema: z.object({ targetRole: z.string().min(2).max(80), topic: z.string().min(2).max(500) }),
    handler: async (args, ctx) => {
      const [row] = await db.insert(communications).values({ companyId: ctx.companyId, senderName: ctx.agentName, receiverLabel: String(args['targetRole']), messageType: 'task_assignment', priority: 'medium', content: `Report requested: ${String(args['topic'])}`, responseStatus: 'sent', hopCount: 1 }).returning();
      return { requestId: row.id };
    },
  },
  {
    name: 'request_review',
    category: 'communication',
    description: 'Request a QA, Security, or CTO code/artifact review.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ reviewer: z.string().min(2).max(100), summary: z.string().min(2).max(1000) }),
    handler: async (args, ctx) => {
      const [row] = await db.insert(communications).values({ companyId: ctx.companyId, senderName: ctx.agentName, receiverLabel: String(args['reviewer']), messageType: 'cross_department_request', priority: 'high', content: `Review requested: ${String(args['summary'])}`, responseStatus: 'sent', hopCount: 1 }).returning();
      return { reviewRequestId: row.id };
    },
  },
  {
    name: 'report_blocker',
    category: 'communication',
    description: 'Escalate a real technical or operational blocker to COO/CEO.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ blocker: z.string().min(3).max(1500) }),
    handler: async (args, ctx) => {
      const [row] = await db.insert(communications).values({ companyId: ctx.companyId, senderName: ctx.agentName, receiverLabel: 'CEO & COO', messageType: 'escalation', priority: 'high', content: `Blocker: ${String(args['blocker'])}`, responseStatus: 'sent', hopCount: 1 }).returning();
      return { escalationId: row.id };
    },
  },
  {
    name: 'record_decision',
    category: 'communication',
    description: 'Persist an executive or architectural decision in company knowledge memory.',
    allowedRoles: ['ceo', 'coo', 'cto', 'security_engineer'],
    zodSchema: z.object({ title: z.string().min(3).max(180), rationale: z.string().min(5).max(3000) }),
    handler: async (args, ctx) => {
      const [row] = await db
        .insert(knowledgeDocs)
        .values({
          companyId: ctx.companyId,
          docType: 'policy',
          title: String(args['title']),
          content: String(args['rationale']),
          allowedDepartments: ['ALL'],
          authorName: ctx.agentName,
        })
        .returning();
      return { decisionDocId: row.id };
    },
  },
  {
    name: 'create_action_item',
    category: 'communication',
    description: 'Record a concrete follow-up action item as a company task.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ title: z.string().min(3).max(200), owner: z.string().max(100).optional() }),
    handler: async (args, ctx) => {
      const [row] = await db.insert(tasks).values({ companyId: ctx.companyId, title: String(args['title']), description: `Owner: ${String(args['owner'] ?? ctx.agentName)}`, status: 'pending', priority: 'medium' }).returning();
      return { taskId: row.id };
    },
  },

  // ---- Artifact Tools ----
  {
    name: 'create_artifact',
    category: 'artifact',
    description: 'Create a real file artifact inside the isolated workspace.',
    allowedRoles: WRITE_ROLES,
    zodSchema: z.object({ path: z.string().min(1).max(300), content: z.string().max(450000), summary: z.string().max(240).optional() }),
    handler: async (args, ctx) => {
      return (await writeWorkspaceFile({ devProjectId: ctx.devProjectId, companyId: ctx.companyId, relPath: String(args['path']), content: String(args['content']), authorAgent: ctx.agentName, changeSummary: String(args['summary'] ?? 'Created artifact'), stageKey: ctx.roleKey })) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'read_artifact',
    category: 'artifact',
    description: 'Read a file artifact from the isolated workspace.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ path: z.string().min(1).max(300) }),
    handler: async (args, ctx) => {
      return readWorkspaceFile(ctx.devProjectId, String(args['path']), 24000) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'update_artifact',
    category: 'artifact',
    description: 'Update an existing file artifact preserving version history.',
    allowedRoles: WRITE_ROLES,
    zodSchema: z.object({ path: z.string().min(1).max(300), content: z.string().max(450000), summary: z.string().max(240).optional() }),
    handler: async (args, ctx) => {
      return (await writeWorkspaceFile({ devProjectId: ctx.devProjectId, companyId: ctx.companyId, relPath: String(args['path']), content: String(args['content']), authorAgent: ctx.agentName, changeSummary: String(args['summary'] ?? 'Updated artifact'), stageKey: ctx.roleKey })) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'list_project_artifacts',
    category: 'artifact',
    description: 'List versioned artifacts persisted for the current project.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(devFiles).where(eq(devFiles.devProjectId, ctx.devProjectId)).limit(100);
      return { files: rows.map((f) => ({ path: f.relPath, version: f.version, sizeBytes: f.sizeBytes, authorAgent: f.authorAgent, sha256: f.sha256 })) };
    },
  },
  {
    name: 'generate_source_file',
    category: 'artifact',
    description: 'Generate a source code file in the isolated workspace.',
    allowedRoles: ['cto', 'backend_developer', 'frontend_developer', 'database_engineer', 'ai_engineer', 'qa_engineer', 'devops'],
    zodSchema: z.object({ path: z.string().min(1).max(300), content: z.string().min(1).max(450000), summary: z.string().max(240).optional() }),
    handler: async (args, ctx) => {
      return (await writeWorkspaceFile({ devProjectId: ctx.devProjectId, companyId: ctx.companyId, relPath: String(args['path']), content: String(args['content']), authorAgent: ctx.agentName, changeSummary: String(args['summary'] ?? 'Generated source file'), stageKey: ctx.roleKey })) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'update_source_file',
    category: 'artifact',
    description: 'Replace contents of a source code file with version increment.',
    allowedRoles: ['cto', 'backend_developer', 'frontend_developer', 'database_engineer', 'ai_engineer', 'qa_engineer', 'security_engineer', 'devops'],
    zodSchema: z.object({ path: z.string().min(1).max(300), content: z.string().min(1).max(450000), summary: z.string().max(240).optional() }),
    handler: async (args, ctx) => {
      return (await writeWorkspaceFile({ devProjectId: ctx.devProjectId, companyId: ctx.companyId, relPath: String(args['path']), content: String(args['content']), authorAgent: ctx.agentName, changeSummary: String(args['summary'] ?? 'Updated source file'), stageKey: ctx.roleKey })) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'generate_documentation',
    category: 'artifact',
    description: 'Generate markdown documentation inside docs/ or README.md.',
    allowedRoles: ['ceo', 'product_manager', 'cto', 'qa_engineer', 'security_engineer', 'devops', 'technical_writer'],
    zodSchema: z.object({ path: z.string().regex(/\.md$/i, 'Must be a .md file').max(240), content: z.string().min(1).max(300000) }),
    handler: async (args, ctx) => {
      return (await writeWorkspaceFile({ devProjectId: ctx.devProjectId, companyId: ctx.companyId, relPath: String(args['path']), content: String(args['content']), authorAgent: ctx.agentName, changeSummary: 'Generated documentation', stageKey: ctx.roleKey })) as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'export_project',
    category: 'artifact',
    description: 'Build a downloadable ZIP archive manifest of the workspace files (no GitHub credentials required).',
    allowedRoles: ['ceo', 'cto', 'devops', 'technical_writer'],
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const files = listWorkspaceFiles(ctx.devProjectId, '.', false).filter((f) => !f.isDir);
      const entries = files.map((f) => {
        const read = readWorkspaceFile(ctx.devProjectId, f.relPath, 250000);
        return { name: f.relPath, content: Buffer.from(read.content, 'utf8') };
      });
      const buf = buildZipBuffer(entries);
      return { filesCount: files.length, zipBytes: buf.length, downloadUrl: `/api/companies/${ctx.companyId}/dev-projects/${ctx.devProjectId}/export.zip` };
    },
  },

  // ---- Validation Tools ----
  {
    name: 'validate_structured_output',
    category: 'validation',
    description: 'Verify JSON text parses cleanly and includes required top-level keys.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ jsonText: z.string().min(2).max(100000), requiredKeys: z.array(z.string()).max(20).optional() }),
    handler: async (args) => {
      try {
        const parsed = JSON.parse(String(args['jsonText'])) as Record<string, unknown>;
        const missing = (args['requiredKeys'] as string[] | undefined)?.filter((k) => !(k in parsed)) ?? [];
        return { valid: missing.length === 0, missingKeys: missing };
      } catch (err) {
        return { valid: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
      }
    },
  },
  {
    name: 'validate_source_structure',
    category: 'validation',
    description: 'Verify generated workspace contains docs, schema, source code, and test directories.',
    allowedRoles: ['cto', 'qa_engineer', 'security_engineer', 'devops'],
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const files = listWorkspaceFiles(ctx.devProjectId, '.', false).filter((f) => !f.isDir).map((f) => f.relPath);
      const checks = {
        hasDocs: files.some((p) => p.startsWith('docs/') || p === 'README.md'),
        hasSchema: files.some((p) => p.startsWith('database/') || p.endsWith('.sql')),
        hasFrontend: files.some((p) => p.startsWith('frontend/')),
        hasBackend: files.some((p) => p.startsWith('backend/')),
        hasTests: files.some((p) => p.startsWith('tests/') || /\.test\./.test(p)),
      };
      return { filesCount: files.length, checks, passed: checks.hasDocs && (checks.hasFrontend || checks.hasBackend) };
    },
  },
  {
    name: 'inspect_source_code',
    category: 'validation',
    description: 'Run the real static security and anti-pattern scan across workspace source files.',
    allowedRoles: ['cto', 'qa_engineer', 'security_engineer'],
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const scan = runStaticSecurityScan(ctx.devProjectId);
      await recordTestResult({
        devProjectId: ctx.devProjectId,
        runType: 'security_scan',
        suiteName: 'phase4_static_security_scan',
        status: scan.status,
        passedCount: Math.max(0, scan.scannedFiles - scan.findings.filter((f) => f.severity === 'high').length),
        failedCount: scan.findings.filter((f) => f.severity === 'high').length,
        output: JSON.stringify(scan, null, 2),
        companyId: ctx.companyId,
        agentName: ctx.agentName,
        stageKey: ctx.roleKey,
      });
      return scan as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'request_code_review',
    category: 'validation',
    description: 'Log a code review request for QA/CTO.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ scope: z.string().min(2).max(500) }),
    handler: async (args, ctx) => {
      await emitDevEvent({ companyId: ctx.companyId, devProjectId: ctx.devProjectId, eventType: 'stage', agentName: ctx.agentName, stageKey: ctx.roleKey, summary: `Code review requested: ${String(args['scope'])}` });
      return { status: 'review_requested', scope: args['scope'] };
    },
  },
  {
    name: 'run_supported_tests',
    category: 'validation',
    description: 'Run real allowlisted syntax checks and unit tests available on the current runtime.',
    allowedRoles: ['backend_developer', 'frontend_developer', 'qa_engineer', 'devops'],
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const files = listWorkspaceFiles(ctx.devProjectId, '.', false).filter((f) => !f.isDir).map((f) => f.relPath);
      const results: Array<{ target: string; status: string; detail: string }> = [];
      for (const rel of files.filter((p) => /\.(py|mjs|cjs)$/.test(p)).slice(0, 12)) {
        const isPy = rel.endsWith('.py');
        const out = await runAllowlistedCommand({
          companyId: ctx.companyId,
          devProjectId: ctx.devProjectId,
          agentName: ctx.agentName,
          stageKey: ctx.roleKey,
          label: isPy ? `py_compile ${rel}` : `node --check ${rel}`,
          binary: isPy ? 'python3' : 'node',
          args: isPy ? ['-m', 'py_compile', rel] : ['--check', rel],
        });
        results.push({ target: rel, status: out.status, detail: (out.stderr || out.stdout || 'ok').slice(0, 300) });
      }
      const nodeTest = files.find((p) => p.startsWith('tests/') && /\.test\.mjs$/.test(p));
      if (nodeTest) {
        const t = await runAllowlistedCommand({ companyId: ctx.companyId, devProjectId: ctx.devProjectId, agentName: ctx.agentName, stageKey: ctx.roleKey, label: `node --test ${nodeTest}`, binary: 'node', args: ['--test', nodeTest] });
        results.push({ target: nodeTest, status: t.status, detail: (t.stderr || t.stdout).slice(0, 400) });
      }
      const pyTest = files.find((p) => p.startsWith('tests/') && p.endsWith('.py'));
      if (pyTest) {
        const t = await runAllowlistedCommand({ companyId: ctx.companyId, devProjectId: ctx.devProjectId, agentName: ctx.agentName, stageKey: ctx.roleKey, label: `unittest ${pyTest}`, binary: 'python3', args: ['-m', 'unittest', pyTest] });
        results.push({ target: pyTest, status: t.status, detail: (t.stderr || t.stdout).slice(0, 400) });
      }
      return { executedCount: results.length, results };
    },
  },
  {
    name: 'request_supported_build',
    category: 'validation',
    description: 'Check if native build tools are available; never fabricates builds.',
    allowedRoles: ['cto', 'devops', 'frontend_developer'],
    zodSchema: z.object({}),
    handler: async () => {
      const caps = detectExecutionCapabilities();
      return {
        buildAvailable: caps.externalWorkerConfigured,
        mode: caps.activeMode,
        message: caps.externalWorkerConfigured
          ? 'Build supported via external execution worker.'
          : 'Full npm/FastAPI containerized build is unavailable inside this single-app cloud runtime. Static checks ran natively; download ZIP to build locally.',
      };
    },
  },
  {
    name: 'get_actual_validation_results',
    category: 'validation',
    description: 'Fetch real recorded test and security scan results for the project.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      const rows = await db.select().from(devTestResults).where(eq(devTestResults.devProjectId, ctx.devProjectId)).orderBy(desc(devTestResults.createdAt)).limit(20);
      return { results: rows.map((r) => ({ id: r.id, runType: r.runType, suiteName: r.suiteName, status: r.status, passedCount: r.passedCount, failedCount: r.failedCount })) };
    },
  },

  // ---- Governance Tools ----
  {
    name: 'check_permissions',
    category: 'governance',
    description: 'Verify whether the calling role is authorized to invoke a given tool.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({ toolName: z.string().min(2).max(80) }),
    handler: async (args, ctx) => {
      const target = PHASE4_TOOLS.find((t) => t.name === String(args['toolName']));
      if (!target) return { allowed: false, reason: 'Unknown tool' };
      const allowed = target.allowedRoles.includes(ctx.roleKey);
      return { allowed, roleKey: ctx.roleKey, toolName: target.name, approvalRequired: Boolean(target.approvalRequired) };
    },
  },
  {
    name: 'check_execution_limits',
    category: 'governance',
    description: 'Inspect remaining free-tier resource budget for this workflow.',
    allowedRoles: ALL_ROLES,
    zodSchema: z.object({}),
    handler: async (_args, ctx) => ({
      modelCallsUsed: ctx.modelCallsUsed,
      maxModelCalls: ctx.maxModelCalls,
      remainingModelCalls: Math.max(0, ctx.maxModelCalls - ctx.modelCallsUsed),
      maxArtifactBytes: DEFAULT_FREE_TIER_LIMITS.maxArtifactBytes,
      maxConcurrentAgents: DEFAULT_FREE_TIER_LIMITS.maxConcurrentAgents,
    }),
  },
  {
    name: 'request_founder_approval',
    category: 'governance',
    description: 'Queue an explicit Founder approval request before release or sensitive action.',
    allowedRoles: ['ceo', 'cto', 'security_engineer', 'devops'],
    approvalRequired: true,
    zodSchema: z.object({ title: z.string().min(3).max(160), description: z.string().min(5).max(3000), category: z.enum(['architecture', 'strategy', 'policy', 'budget', 'sales_outreach']).optional() }),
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
      return { approvalId: row.id, status: 'pending' };
    },
  },
  {
    name: 'pause_workflow',
    category: 'governance',
    description: 'Pause the active project workflow while preserving all checkpoints.',
    allowedRoles: ['ceo', 'coo', 'cto'],
    zodSchema: z.object({ reason: z.string().max(500).optional() }),
    handler: async (args, ctx) => {
      await db.update(devProjects).set({ status: 'paused', currentStage: 'paused', errorMessage: String(args['reason'] ?? 'Paused by governance tool'), updatedAt: new Date() }).where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId)));
      return { status: 'paused' };
    },
  },
  {
    name: 'resume_workflow',
    category: 'governance',
    description: 'Mark a paused project ready to resume.',
    allowedRoles: ['ceo', 'coo', 'cto'],
    zodSchema: z.object({}),
    handler: async (_args, ctx) => {
      await db.update(devProjects).set({ status: 'running', updatedAt: new Date() }).where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId)));
      return { status: 'running' };
    },
  },
  {
    name: 'cancel_workflow',
    category: 'governance',
    description: 'Cancel the active project workflow.',
    allowedRoles: ['ceo', 'coo'],
    zodSchema: z.object({ reason: z.string().max(500).optional() }),
    handler: async (args, ctx) => {
      await db.update(devProjects).set({ status: 'cancelled', currentStage: 'cancelled', errorMessage: String(args['reason'] ?? 'Cancelled by governance tool'), updatedAt: new Date() }).where(and(eq(devProjects.id, ctx.devProjectId), eq(devProjects.companyId, ctx.companyId)));
      return { status: 'cancelled' };
    },
  },
];

export function listPhase4ToolsMetadata() {
  return PHASE4_TOOLS.map((t) => ({
    name: t.name,
    category: t.category,
    description: t.description,
    allowedRoles: t.allowedRoles,
    approvalRequired: Boolean(t.approvalRequired),
  }));
}

export async function executePhase4Action(
  action: AgentActionRequest,
  ctx: Phase4ToolContext,
): Promise<{ action: AgentActionRequest; result: Record<string, unknown> }> {
  const tool = PHASE4_TOOLS.find((t) => t.name === action.toolName);
  if (!tool) {
    return {
      action: { ...action, status: 'denied' },
      result: { error: `Unknown Phase 4 tool: ${action.toolName}` },
    };
  }
  if (!tool.allowedRoles.includes(ctx.roleKey)) {
    return {
      action: { ...action, status: 'denied' },
      result: { error: `RBAC denied: role "${ctx.roleKey}" cannot execute "${tool.name}".` },
    };
  }
  const parsed = tool.zodSchema.safeParse(action.parameters);
  if (!parsed.success) {
    return {
      action: { ...action, status: 'failed' },
      result: { error: `Invalid arguments: ${parsed.error.issues.map((i) => i.message).join('; ')}` },
    };
  }
  try {
    const result = await tool.handler(parsed.data as Record<string, unknown>, ctx);
    return {
      action: { ...action, status: 'completed' },
      result,
    };
  } catch (err) {
    return {
      action: { ...action, status: 'failed' },
      result: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}
