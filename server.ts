import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';

import { db } from './src/db/index.ts';
import {
  activityLogs,
  agentExecutions,
  agents,
  approvals,
  artifacts,
  communications,
  companies,
  companyReports,
  departments,
  devProjects,
  financialRecords,
  hrRecords,
  knowledgeDocs,
  marketingCampaigns,
  meetingMessages,
  meetings,
  projects,
  salesLeads,
  supportTickets,
  tasks,
} from './src/db/schema.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { getOrCreateUser, getOwnedCompany, recordActivity } from './src/server/dbHelpers.ts';
import { provisionOrganization } from './src/server/seedCompany.ts';
import {
  executeAgentTask,
  generateCompanyReport,
  generateLeadOutreach,
  generateMarketingCampaignDraft,
  generateSupportResponse,
  runCeoStrategicPlan,
  runMeetingRound,
  runProductPipeline,
  summarizeMeeting,
} from './src/server/orchestrator.ts';
import { broadcastCompanyEvent, setupWebSocketServer } from './src/server/ws.ts';
import { DEPARTMENT_BLUEPRINTS } from './src/server/blueprints.ts';
import {
  PHASE2_LIMITS,
  ensureDepartmentCoverage,
  generateSpecializedEmployees,
  reviewTaskByTeamLead,
  runChainOfCommandWorkflow,
} from './src/server/phase2Orchestrator.ts';
import {
  cancelDevProject,
  createDevProject,
  getDevProjectSnapshot,
  pauseDevProject,
  recoverInterruptedDevProjects,
  requestDeploymentApproval,
  retryDevWorkflowStep,
  runProjectVerification,
  startDevProjectWorkflow,
} from './src/server/devOrchestrator.ts';
import {
  checkPreviewHealth,
  detectExecutionCapabilities,
  runProjectGitDiff,
  startPreviewSession,
  stopPreviewSession,
} from './src/server/executionWorker.ts';
import {
  createWorkspaceZip,
  getFileVersionHistory,
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
} from './src/server/workspaceManager.ts';
import {
  runInfrastructureCheck,
  testGeminiConnectivity,
  testLocalAiInference,
  testSecureCodeExecution,
} from './src/server/infraCheck.ts';
import { probeWorkerHealth } from './src/server/executionProviders.ts';
import { saveLocalAiSettings } from './src/server/hardwareConfig.ts';
import { checkOllamaStatus, pullOllamaModel } from './src/server/ollamaClient.ts';
import { runQuotaSmartNativeBuild } from './src/server/nativeCompactPipeline.ts';
import { buildCapabilityRegistry, runLiveNativeAiProbe } from './src/server/capabilityRegistry.ts';
import { listPhase4ToolsMetadata } from './src/server/agentRuntimeTools.ts';
import {
  buildPhase4SupabaseBundle,
  controlPhase4Run,
  getPhase4RunState,
  startPhase4AutonomousRun,
} from './src/server/agentRuntimeEngine.ts';
import {
  handleAiCeoPlan,
  handleAiProbe,
  handleCapabilities,
  handlePublicSupabaseConfig,
  handleWorkerTick,
  handleWorkflowResume,
  handleWorkflowStart,
} from './api/_lib/router.ts';
import { handleAiStep, handleGenerateTeam } from './api/_lib/aiStep.ts';
import { getRequestId, type ServerlessRequest, type ServerlessResponse } from './api/_lib/http.ts';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

// Security headers (compatible with AI Studio iframe embedding)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Rate limiting for API routes
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 24,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI workflow rate limit reached. Please wait a moment.' },
});

app.use('/api', apiLimiter);

// Health endpoint (no DB probe on startup)
app.get('/api/health', (req, res) => {
  const requestId = getRequestId(req as unknown as ServerlessRequest);
  res.setHeader('X-Request-Id', requestId);
  res.json({
    ok: true,
    success: true,
    requestId,
    status: 'ok',
    service: 'AutoCompany',
    runtime: 'express-local',
    aiConfigured: Boolean(process.env['GEMINI_API_KEY']?.trim()),
    checkedAt: new Date().toISOString(),
  });
});

// Public browser-safe Supabase runtime configuration (never exposes secrets)
app.get('/api/config/supabase', (req, res) => {
  void handlePublicSupabaseConfig(req as unknown as ServerlessRequest, res as unknown as ServerlessResponse);
});

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function resolveCompany(req: AuthRequest, res: express.Response) {
  const companyId = parseId(req.params.companyId);
  if (!companyId) {
    res.status(400).json({ error: 'Invalid company ID' });
    return null;
  }
  const user = await getOrCreateUser(
    req.user!.uid,
    req.user!.email ?? '',
    typeof req.user!.name === 'string' ? req.user!.name : undefined,
  );
  const company = await getOwnedCompany(companyId, user.id);
  if (!company) {
    res.status(404).json({ error: 'Company not found or access denied' });
    return null;
  }
  return { user, company };
}

function sendError(res: express.Response, error: unknown, fallback = 'Request failed') {
  const message = error instanceof Error ? error.message : fallback;
  const lower = message.toLowerCase();
  const isRateLimit =
    (error as { status?: number })?.status === 429 ||
    message.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('free tier daily quota');

  if (isRateLimit) {
    console.warn(`[quota] ${fallback}: ${message}`);
    res.status(429).json({ error: message, code: 'RATE_LIMITED' });
    return;
  }

  console.error(fallback, error);
  const status = message.includes('paused by the Founder')
    ? 409
    : message.includes('not found')
      ? 404
      : message.includes('GEMINI_API_KEY')
        ? 503
        : 500;
  res.status(status).json({ error: message });
}

// ---------- AUTH PROFILE ----------
app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await getOrCreateUser(
      req.user!.uid,
      req.user!.email ?? '',
      typeof req.user!.name === 'string' ? req.user!.name : undefined,
    );
    res.json({ user });
  } catch (error) {
    sendError(res, error, 'Failed to load profile');
  }
});

// ---------- COMPANIES ----------
app.get('/api/companies', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await getOrCreateUser(
      req.user!.uid,
      req.user!.email ?? '',
      typeof req.user!.name === 'string' ? req.user!.name : undefined,
    );
    const list = await db
      .select()
      .from(companies)
      .where(eq(companies.ownerId, user.id))
      .orderBy(desc(companies.createdAt));
    res.json({ companies: list });
  } catch (error) {
    sendError(res, error, 'Failed to list companies');
  }
});

const createCompanySchema = z.object({
  name: z.string().min(2).max(120),
  industry: z.string().min(2).max(100),
  description: z.string().min(5).max(2000),
  objectives: z.string().min(5).max(2000),
  initialIdea: z.string().min(5).max(2500),
  companySize: z.string().max(100).optional(),
  operationalPreferences: z.string().max(120).optional(),
  goals: z.string().min(3).max(2000),
  targetCustomers: z.string().min(3).max(1000),
  includeDemoData: z.boolean().optional(),
});

app.post('/api/companies', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = createCompanySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid company details', details: parsed.error.flatten() });
      return;
    }
    const user = await getOrCreateUser(
      req.user!.uid,
      req.user!.email ?? '',
      typeof req.user!.name === 'string' ? req.user!.name : undefined,
    );
    const d = parsed.data;
    const [created] = await db
      .insert(companies)
      .values({
        ownerId: user.id,
        name: d.name.trim(),
        industry: d.industry.trim(),
        description: d.description.trim(),
        objectives: d.objectives.trim(),
        initialIdea: d.initialIdea.trim(),
        companySize: d.companySize ?? 'Startup (15-40 Agents)',
        operationalPreferences: d.operationalPreferences ?? 'Balanced Governance',
        goals: d.goals.trim(),
        targetCustomers: d.targetCustomers.trim(),
        workflowStatus: 'active',
      })
      .returning();

    try {
      await provisionOrganization(created.id, d.includeDemoData ?? true);
    } catch (provisionError) {
      await db.delete(companies).where(eq(companies.id, created.id)).catch(() => {});
      throw provisionError;
    }
    const [updated] = await db.select().from(companies).where(eq(companies.id, created.id)).limit(1);
    res.status(201).json({ company: updated });
  } catch (error) {
    sendError(res, error, 'Failed to create company');
  }
});

app.get('/api/companies/:companyId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    res.json({ company: ctx.company });
  } catch (error) {
    sendError(res, error, 'Failed to fetch company');
  }
});

app.patch('/api/companies/:companyId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;

    const patchSchema = z.object({
      name: z.string().min(2).max(120).optional(),
      industry: z.string().min(2).max(100).optional(),
      description: z.string().max(2000).optional(),
      objectives: z.string().max(2000).optional(),
      initialIdea: z.string().max(2500).optional(),
      companySize: z.string().max(100).optional(),
      operationalPreferences: z.string().max(120).optional(),
      goals: z.string().max(2000).optional(),
      targetCustomers: z.string().max(1000).optional(),
      workflowStatus: z.enum(['active', 'paused']).optional(),
    });
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid update payload' });
      return;
    }

    const [updated] = await db
      .update(companies)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(companies.id, ctx.company.id))
      .returning();

    if (parsed.data.workflowStatus) {
      await recordActivity({
        companyId: ctx.company.id,
        actorType: 'founder',
        actorName: ctx.user.displayName,
        action: parsed.data.workflowStatus === 'paused' ? 'workflows_paused' : 'workflows_resumed',
        entityType: 'company',
        entityId: ctx.company.id,
        details: `Founder ${parsed.data.workflowStatus === 'paused' ? 'paused' : 'resumed'} autonomous company workflows.`,
        level: parsed.data.workflowStatus === 'paused' ? 'warning' : 'info',
      });
      broadcastCompanyEvent(ctx.company.id, 'company:updated', { workflowStatus: parsed.data.workflowStatus });
    }

    res.json({ company: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update company');
  }
});

app.post('/api/companies/:companyId/ceo/bootstrap', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const plan = await runCeoStrategicPlan(ctx.company.id);
    const [updated] = await db.select().from(companies).where(eq(companies.id, ctx.company.id)).limit(1);
    res.json({ company: updated, plan });
  } catch (error) {
    sendError(res, error, 'CEO strategic planning failed');
  }
});

// ---------- OVERVIEW ----------
app.get('/api/companies/:companyId/overview', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const cid = ctx.company.id;

    const [depts, agts, projs, tsks, mtgs, leads, apps, logs, fin] = await Promise.all([
      db.select().from(departments).where(eq(departments.companyId, cid)),
      db.select().from(agents).where(eq(agents.companyId, cid)),
      db.select().from(projects).where(eq(projects.companyId, cid)),
      db.select().from(tasks).where(eq(tasks.companyId, cid)),
      db.select().from(meetings).where(eq(meetings.companyId, cid)),
      db.select().from(salesLeads).where(eq(salesLeads.companyId, cid)),
      db.select().from(approvals).where(eq(approvals.companyId, cid)),
      db.select().from(activityLogs).where(eq(activityLogs.companyId, cid)).orderBy(desc(activityLogs.createdAt)).limit(12),
      db.select().from(financialRecords).where(eq(financialRecords.companyId, cid)),
    ]);

    const deptPerformance = depts.map((d) => {
      const deptTasks = tsks.filter((t) => t.departmentId === d.id);
      const completed = deptTasks.filter((t) => t.status === 'completed').length;
      const agentCount = agts.filter((a) => a.departmentId === d.id).length;
      return {
        id: d.id,
        name: d.name,
        code: d.code,
        agentCount,
        totalTasks: deptTasks.length,
        completedTasks: completed,
        budgetAllocated: Number(d.budgetAllocated ?? 0),
      };
    });

    const stageCounts: Record<string, { stage: string; count: number; value: number }> = {};
    for (const l of leads) {
      const cur = stageCounts[l.stage] ?? { stage: l.stage, count: 0, value: 0 };
      cur.count += 1;
      cur.value += Number(l.estimatedValue ?? 0);
      stageCounts[l.stage] = cur;
    }

    res.json({
      company: ctx.company,
      metrics: {
        totalAgents: agts.length,
        activeAgents: agts.filter((a) => a.status === 'active').length,
        departments: depts.length,
        activeProjects: projs.filter((p) => p.status === 'active').length,
        pendingTasks: tsks.filter((t) => t.status !== 'completed' && t.status !== 'rejected').length,
        completedTasks: tsks.filter((t) => t.status === 'completed').length,
        activeMeetings: mtgs.filter((m) => m.status === 'active' || m.status === 'scheduled').length,
        pendingApprovals: apps.filter((a) => a.status === 'pending').length,
        totalPipelineValue: leads.reduce((sum, l) => sum + Number(l.estimatedValue ?? 0), 0),
        simulatedBudgetTotal: fin
          .filter((f) => f.recordType === 'budget')
          .reduce((sum, f) => sum + Number(f.amount ?? 0), 0),
      },
      deptPerformance,
      pipelineByStage: Object.values(stageCounts),
      recentActivities: logs,
      pendingApprovalsList: apps.filter((a) => a.status === 'pending').slice(0, 5),
    });
  } catch (error) {
    sendError(res, error, 'Failed to load company overview');
  }
});

// ---------- DEPARTMENTS ----------
app.get('/api/companies/:companyId/departments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(departments)
      .where(eq(departments.companyId, ctx.company.id))
      .orderBy(departments.id);
    res.json({ departments: rows });
  } catch (error) {
    sendError(res, error, 'Failed to load departments');
  }
});

app.post('/api/companies/:companyId/departments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      name: z.string().min(2).max(100),
      code: z.string().min(2).max(10),
      description: z.string().min(3).max(800),
      objectives: z.string().max(800).optional(),
      budgetAllocated: z.number().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid department payload' });
      return;
    }
    const slug = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const [created] = await db
      .insert(departments)
      .values({
        companyId: ctx.company.id,
        name: parsed.data.name,
        slug,
        code: parsed.data.code.toUpperCase(),
        description: parsed.data.description,
        objectives: parsed.data.objectives ?? '',
        budgetAllocated: String(parsed.data.budgetAllocated ?? 0),
        isRecommended: false,
      })
      .returning();
    res.status(201).json({ department: created });
  } catch (error) {
    sendError(res, error, 'Failed to create department');
  }
});

// ---------- AGENTS ----------
app.get('/api/companies/:companyId/agents', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(agents)
      .where(eq(agents.companyId, ctx.company.id))
      .orderBy(agents.id);
    res.json({ agents: rows });
  } catch (error) {
    sendError(res, error, 'Failed to load agents');
  }
});

app.post('/api/companies/:companyId/agents', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      name: z.string().min(2).max(100),
      designation: z.string().min(2).max(120),
      departmentId: z.number().int().positive().nullable().optional(),
      tier: z.enum(['ceo', 'executive', 'head', 'lead', 'employee']).optional(),
      managerAgentId: z.number().int().positive().nullable().optional(),
      responsibilities: z.string().min(5).max(1500),
      skills: z.array(z.string()).optional(),
      systemPrompt: z.string().max(2500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid agent payload' });
      return;
    }
    const employeeCode = `AGT-${Math.floor(100 + Math.random() * 899)}`;
    const [created] = await db
      .insert(agents)
      .values({
        companyId: ctx.company.id,
        departmentId: parsed.data.departmentId ?? null,
        employeeCode,
        name: parsed.data.name,
        designation: parsed.data.designation,
        tier: parsed.data.tier ?? 'employee',
        managerAgentId: parsed.data.managerAgentId ?? null,
        responsibilities: parsed.data.responsibilities,
        skills: parsed.data.skills ?? [],
        systemPrompt:
          parsed.data.systemPrompt?.trim() ||
          `You are ${parsed.data.name}, ${parsed.data.designation} at ${ctx.company.name}. Responsibilities: ${parsed.data.responsibilities}`,
        status: 'active',
      })
      .returning();

    await recordActivity({
      companyId: ctx.company.id,
      actorType: 'founder',
      actorName: ctx.user.displayName,
      action: 'agent_created',
      entityType: 'agent',
      entityId: created.id,
      details: `Added AI agent ${created.name} (${created.designation}).`,
    });

    res.status(201).json({ agent: created });
  } catch (error) {
    sendError(res, error, 'Failed to create agent');
  }
});

app.patch('/api/companies/:companyId/agents/:agentId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const agentId = parseId(req.params.agentId);
    if (!agentId) {
      res.status(400).json({ error: 'Invalid agent ID' });
      return;
    }
    const schema = z.object({
      name: z.string().min(2).max(100).optional(),
      designation: z.string().min(2).max(120).optional(),
      status: z.enum(['active', 'inactive', 'busy']).optional(),
      responsibilities: z.string().max(1500).optional(),
      skills: z.array(z.string()).optional(),
      systemPrompt: z.string().max(2500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid agent update' });
      return;
    }
    const [updated] = await db
      .update(agents)
      .set(parsed.data)
      .where(and(eq(agents.id, agentId), eq(agents.companyId, ctx.company.id)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
    res.json({ agent: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update agent');
  }
});

// ---------- PROJECTS ----------
app.get('/api/companies/:companyId/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.companyId, ctx.company.id))
      .orderBy(desc(projects.createdAt));
    res.json({ projects: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch projects');
  }
});

app.post('/api/companies/:companyId/projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      name: z.string().min(2).max(150),
      description: z.string().min(3).max(1500),
      departmentId: z.number().int().positive().nullable().optional(),
      priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      targetDate: z.string().max(40).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid project payload' });
      return;
    }
    const [created] = await db
      .insert(projects)
      .values({
        companyId: ctx.company.id,
        name: parsed.data.name,
        description: parsed.data.description,
        departmentId: parsed.data.departmentId ?? null,
        priority: parsed.data.priority ?? 'high',
        targetDate: parsed.data.targetDate ?? '',
        status: 'active',
        progress: 0,
      })
      .returning();
    res.status(201).json({ project: created });
  } catch (error) {
    sendError(res, error, 'Failed to create project');
  }
});

// ---------- TASKS ----------
app.get('/api/companies/:companyId/tasks', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(tasks)
      .where(eq(tasks.companyId, ctx.company.id))
      .orderBy(desc(tasks.updatedAt));
    res.json({ tasks: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch tasks');
  }
});

app.post('/api/companies/:companyId/tasks', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      title: z.string().min(2).max(180),
      description: z.string().min(3).max(2000),
      projectId: z.number().int().positive().nullable().optional(),
      departmentId: z.number().int().positive().nullable().optional(),
      assigneeAgentId: z.number().int().positive().nullable().optional(),
      priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      dueDate: z.string().max(40).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid task payload' });
      return;
    }
    const [created] = await db
      .insert(tasks)
      .values({
        companyId: ctx.company.id,
        title: parsed.data.title,
        description: parsed.data.description,
        projectId: parsed.data.projectId ?? null,
        departmentId: parsed.data.departmentId ?? null,
        assigneeAgentId: parsed.data.assigneeAgentId ?? null,
        priority: parsed.data.priority ?? 'medium',
        dueDate: parsed.data.dueDate ?? '',
        status: parsed.data.assigneeAgentId ? 'assigned' : 'pending',
      })
      .returning();
    broadcastCompanyEvent(ctx.company.id, 'task:created', { taskId: created.id });
    res.status(201).json({ task: created });
  } catch (error) {
    sendError(res, error, 'Failed to create task');
  }
});

app.patch('/api/companies/:companyId/tasks/:taskId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const taskId = parseId(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task ID' });
      return;
    }
    const schema = z.object({
      status: z.enum(['pending', 'assigned', 'in_progress', 'under_review', 'blocked', 'completed', 'rejected']).optional(),
      reviewNotes: z.string().max(2000).optional(),
      assigneeAgentId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid task update' });
      return;
    }
    const [updated] = await db
      .update(tasks)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(tasks.id, taskId), eq(tasks.companyId, ctx.company.id)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    broadcastCompanyEvent(ctx.company.id, 'task:updated', { taskId, status: updated.status });
    res.json({ task: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update task');
  }
});

app.post('/api/companies/:companyId/tasks/:taskId/execute', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const taskId = parseId(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task ID' });
      return;
    }
    const result = await executeAgentTask(ctx.company.id, taskId);
    const [updated] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
    res.json({ task: updated, result });
  } catch (error) {
    sendError(res, error, 'Task execution failed');
  }
});

// ---------- PHASE 2: REAL AI ACTIVATION & CHAIN OF COMMAND ----------
app.post('/api/companies/:companyId/repair-departments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const result = await ensureDepartmentCoverage(ctx.company.id);
    const allDepts = await db.select().from(departments).where(eq(departments.companyId, ctx.company.id));
    res.json({
      ...result,
      departmentCount: allDepts.length,
    });
  } catch (error) {
    sendError(res, error, 'Failed to verify and repair departments');
  }
});

app.post('/api/companies/:companyId/agents/generate-team', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      departmentId: z.number().int().positive(),
      count: z.number().int().min(1).max(PHASE2_LIMITS.maxDynamicEmployeesPerCall).optional(),
      focusArea: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid team generation payload' });
      return;
    }
    const result = await generateSpecializedEmployees(
      ctx.company.id,
      parsed.data.departmentId,
      parsed.data.count ?? 2,
      parsed.data.focusArea,
    );
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Failed to generate specialized AI employees');
  }
});

app.post('/api/companies/:companyId/tasks/:taskId/review', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const taskId = parseId(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task ID' });
      return;
    }
    const result = await reviewTaskByTeamLead(ctx.company.id, taskId);
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Team Lead review failed');
  }
});

app.get('/api/companies/:companyId/workflows/limits', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const [deptRows, recentExecs, agentRows] = await Promise.all([
      db.select().from(departments).where(eq(departments.companyId, ctx.company.id)),
      db
        .select()
        .from(agentExecutions)
        .where(eq(agentExecutions.companyId, ctx.company.id))
        .orderBy(desc(agentExecutions.createdAt))
        .limit(20),
      db.select().from(agents).where(eq(agents.companyId, ctx.company.id)),
    ]);

    const existingSlugs = new Set(deptRows.map((d) => d.slug));
    const existingCodes = new Set(deptRows.map((d) => d.code));
    const missingStandardDepartments = DEPARTMENT_BLUEPRINTS
      .filter((bp) => !existingSlugs.has(bp.slug) && !existingCodes.has(bp.code))
      .map((bp) => ({ name: bp.name, code: bp.code, slug: bp.slug }));

    res.json({
      limits: PHASE2_LIMITS,
      departmentCount: deptRows.length,
      standardDepartmentTarget: DEPARTMENT_BLUEPRINTS.length,
      missingStandardDepartments,
      agentCount: agentRows.length,
      busyAgentCount: agentRows.filter((a) => a.status === 'busy').length,
      recentExecutions: recentExecs,
    });
  } catch (error) {
    sendError(res, error, 'Failed to load workflow limits');
  }
});

app.post('/api/companies/:companyId/workflows/chain-of-command', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  req.setTimeout(240000);
  res.setTimeout(240000);
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      directive: z.string().min(10).max(2000),
      departmentId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a directive of at least 10 characters.' });
      return;
    }
    const trace = await runChainOfCommandWorkflow(
      ctx.company.id,
      parsed.data.directive,
      parsed.data.departmentId ?? null,
    );
    res.json({ trace });
  } catch (error) {
    sendError(res, error, 'Chain-of-command workflow failed');
  }
});

// ---------- MEETINGS ----------
app.get('/api/companies/:companyId/meetings', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(meetings)
      .where(eq(meetings.companyId, ctx.company.id))
      .orderBy(desc(meetings.updatedAt));
    res.json({ meetings: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch meetings');
  }
});

app.post('/api/companies/:companyId/meetings', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      title: z.string().min(2).max(160),
      meetingType: z.enum(['board', 'department', 'cross_department', 'emergency']),
      topic: z.string().min(3).max(1000),
      agenda: z.array(z.string()).optional(),
      participantAgentIds: z.array(z.number().int().positive()).optional(),
      departmentId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid meeting payload' });
      return;
    }
    const [created] = await db
      .insert(meetings)
      .values({
        companyId: ctx.company.id,
        title: parsed.data.title,
        meetingType: parsed.data.meetingType,
        topic: parsed.data.topic,
        agenda: parsed.data.agenda ?? [],
        participantAgentIds: parsed.data.participantAgentIds ?? [],
        departmentId: parsed.data.departmentId ?? null,
        status: 'scheduled',
      })
      .returning();
    res.status(201).json({ meeting: created });
  } catch (error) {
    sendError(res, error, 'Failed to create meeting');
  }
});

app.get('/api/companies/:companyId/meetings/:meetingId/messages', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const meetingId = parseId(req.params.meetingId);
    if (!meetingId) {
      res.status(400).json({ error: 'Invalid meeting ID' });
      return;
    }
    const [mtg] = await db
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.companyId, ctx.company.id)))
      .limit(1);
    if (!mtg) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }
    const msgs = await db
      .select()
      .from(meetingMessages)
      .where(eq(meetingMessages.meetingId, meetingId))
      .orderBy(meetingMessages.createdAt);
    res.json({ meeting: mtg, messages: msgs });
  } catch (error) {
    sendError(res, error, 'Failed to fetch meeting messages');
  }
});

app.post('/api/companies/:companyId/meetings/:meetingId/run-round', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const meetingId = parseId(req.params.meetingId);
    if (!meetingId) {
      res.status(400).json({ error: 'Invalid meeting ID' });
      return;
    }
    const prompt = typeof req.body?.founderPrompt === 'string' ? req.body.founderPrompt : undefined;
    const newMessages = await runMeetingRound(ctx.company.id, meetingId, prompt);
    res.json({ messages: newMessages });
  } catch (error) {
    sendError(res, error, 'Meeting round failed');
  }
});

app.post('/api/companies/:companyId/meetings/:meetingId/summarize', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const meetingId = parseId(req.params.meetingId);
    if (!meetingId) {
      res.status(400).json({ error: 'Invalid meeting ID' });
      return;
    }
    const updated = await summarizeMeeting(ctx.company.id, meetingId);
    res.json({ meeting: updated });
  } catch (error) {
    sendError(res, error, 'Meeting summarization failed');
  }
});

// ---------- COMMUNICATIONS ----------
app.get('/api/companies/:companyId/communications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(communications)
      .where(eq(communications.companyId, ctx.company.id))
      .orderBy(desc(communications.createdAt))
      .limit(100);
    res.json({ communications: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch communications');
  }
});

app.post('/api/companies/:companyId/communications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      receiverLabel: z.string().min(2).max(120),
      messageType: z.enum([
        'task_assignment',
        'task_completion',
        'approval_request',
        'progress_update',
        'issue_report',
        'meeting_invitation',
        'cross_department_request',
        'escalation',
      ]),
      priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      content: z.string().min(3).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid communication payload' });
      return;
    }
    const [created] = await db
      .insert(communications)
      .values({
        companyId: ctx.company.id,
        senderName: `${ctx.user.displayName} (Founder)`,
        receiverLabel: parsed.data.receiverLabel,
        messageType: parsed.data.messageType,
        priority: parsed.data.priority ?? 'medium',
        content: parsed.data.content,
        responseStatus: 'sent',
        hopCount: 0,
      })
      .returning();
    broadcastCompanyEvent(ctx.company.id, 'comm:created', { id: created.id });
    res.status(201).json({ communication: created });
  } catch (error) {
    sendError(res, error, 'Failed to send message');
  }
});

// ---------- APPROVALS ----------
app.get('/api/companies/:companyId/approvals', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(approvals)
      .where(eq(approvals.companyId, ctx.company.id))
      .orderBy(desc(approvals.createdAt));
    res.json({ approvals: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch approvals');
  }
});

app.patch('/api/companies/:companyId/approvals/:approvalId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const approvalId = parseId(req.params.approvalId);
    if (!approvalId) {
      res.status(400).json({ error: 'Invalid approval ID' });
      return;
    }
    const schema = z.object({
      status: z.enum(['approved', 'rejected']),
      decisionNotes: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid decision payload' });
      return;
    }
    const [updated] = await db
      .update(approvals)
      .set({
        status: parsed.data.status,
        decisionNotes: parsed.data.decisionNotes ?? '',
        decidedAt: new Date(),
      })
      .where(and(eq(approvals.id, approvalId), eq(approvals.companyId, ctx.company.id)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Approval request not found' });
      return;
    }
    await recordActivity({
      companyId: ctx.company.id,
      actorType: 'founder',
      actorName: ctx.user.displayName,
      action: `approval_${parsed.data.status}`,
      entityType: 'approval',
      entityId: approvalId,
      details: `Founder ${parsed.data.status} "${updated.title}".`,
    });
    broadcastCompanyEvent(ctx.company.id, 'approval:updated', { approvalId, status: updated.status });
    res.json({ approval: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update approval');
  }
});

// ---------- PRODUCT DEVELOPMENT / ARTIFACTS ----------
app.get('/api/companies/:companyId/artifacts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(artifacts)
      .where(eq(artifacts.companyId, ctx.company.id))
      .orderBy(desc(artifacts.createdAt));
    res.json({ artifacts: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch artifacts');
  }
});

app.post('/api/companies/:companyId/product-pipeline', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      featureBrief: z.string().min(10).max(2500),
      projectId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a feature brief (at least 10 characters).' });
      return;
    }
    const created = await runProductPipeline(ctx.company.id, parsed.data.featureBrief, parsed.data.projectId);
    res.status(201).json({ artifacts: created });
  } catch (error) {
    sendError(res, error, 'Product development pipeline failed');
  }
});

// ---------- SALES CRM ----------
app.get('/api/companies/:companyId/sales', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(salesLeads)
      .where(eq(salesLeads.companyId, ctx.company.id))
      .orderBy(desc(salesLeads.updatedAt));
    res.json({ leads: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch sales leads');
  }
});

app.post('/api/companies/:companyId/sales', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      contactName: z.string().min(2).max(120),
      organization: z.string().min(2).max(140),
      email: z.string().max(140).optional(),
      industry: z.string().max(100).optional(),
      estimatedValue: z.number().min(0).optional(),
      stage: z.enum(['new_lead', 'qualified', 'contacted', 'interested', 'proposal_sent', 'negotiation', 'won', 'lost']).optional(),
      notes: z.string().max(1500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid lead payload' });
      return;
    }
    const [created] = await db
      .insert(salesLeads)
      .values({
        companyId: ctx.company.id,
        contactName: parsed.data.contactName,
        organization: parsed.data.organization,
        email: parsed.data.email ?? '',
        industry: parsed.data.industry ?? ctx.company.industry,
        estimatedValue: String(parsed.data.estimatedValue ?? 0),
        stage: parsed.data.stage ?? 'new_lead',
        notes: parsed.data.notes ?? '',
        isDemo: false,
      })
      .returning();
    res.status(201).json({ lead: created });
  } catch (error) {
    sendError(res, error, 'Failed to create lead');
  }
});

app.patch('/api/companies/:companyId/sales/:leadId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const leadId = parseId(req.params.leadId);
    if (!leadId) {
      res.status(400).json({ error: 'Invalid lead ID' });
      return;
    }
    const schema = z.object({
      stage: z.enum(['new_lead', 'qualified', 'contacted', 'interested', 'proposal_sent', 'negotiation', 'won', 'lost']).optional(),
      notes: z.string().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid lead update' });
      return;
    }
    const [updated] = await db
      .update(salesLeads)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(salesLeads.id, leadId), eq(salesLeads.companyId, ctx.company.id)))
      .returning();
    res.json({ lead: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update lead');
  }
});

app.post('/api/companies/:companyId/sales/:leadId/draft-outreach', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const leadId = parseId(req.params.leadId);
    if (!leadId) {
      res.status(400).json({ error: 'Invalid lead ID' });
      return;
    }
    const updated = await generateLeadOutreach(ctx.company.id, leadId);
    res.json({ lead: updated });
  } catch (error) {
    sendError(res, error, 'Failed to draft outreach');
  }
});

// ---------- MARKETING ----------
app.get('/api/companies/:companyId/marketing', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(marketingCampaigns)
      .where(eq(marketingCampaigns.companyId, ctx.company.id))
      .orderBy(desc(marketingCampaigns.createdAt));
    res.json({ campaigns: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch marketing campaigns');
  }
});

app.post('/api/companies/:companyId/marketing', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      name: z.string().min(2).max(160),
      channel: z.string().min(2).max(100),
      targetAudience: z.string().min(3).max(500),
      objective: z.string().min(3).max(800),
      budgetEstimate: z.number().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid campaign payload' });
      return;
    }
    const [created] = await db
      .insert(marketingCampaigns)
      .values({
        companyId: ctx.company.id,
        name: parsed.data.name,
        channel: parsed.data.channel,
        targetAudience: parsed.data.targetAudience,
        objective: parsed.data.objective,
        budgetEstimate: String(parsed.data.budgetEstimate ?? 0),
        status: 'planned',
        isSimulated: true,
      })
      .returning();
    res.status(201).json({ campaign: created });
  } catch (error) {
    sendError(res, error, 'Failed to create campaign');
  }
});

app.post('/api/companies/:companyId/marketing/:campaignId/generate', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const campaignId = parseId(req.params.campaignId);
    if (!campaignId) {
      res.status(400).json({ error: 'Invalid campaign ID' });
      return;
    }
    const updated = await generateMarketingCampaignDraft(ctx.company.id, campaignId);
    res.json({ campaign: updated });
  } catch (error) {
    sendError(res, error, 'Failed to generate campaign assets');
  }
});

// ---------- HUMAN RESOURCES ----------
app.get('/api/companies/:companyId/hr', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(hrRecords)
      .where(eq(hrRecords.companyId, ctx.company.id))
      .orderBy(desc(hrRecords.createdAt));
    res.json({ records: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch HR records');
  }
});

app.post('/api/companies/:companyId/hr', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      recordType: z.enum(['staffing_plan', 'recruitment', 'onboarding', 'performance_review']),
      title: z.string().min(2).max(160),
      candidateOrAgentName: z.string().min(2).max(120),
      targetRole: z.string().min(2).max(120),
      stage: z.string().max(60).optional(),
      summary: z.string().max(1500).optional(),
      departmentId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid HR record payload' });
      return;
    }
    const [created] = await db
      .insert(hrRecords)
      .values({
        companyId: ctx.company.id,
        recordType: parsed.data.recordType,
        title: parsed.data.title,
        candidateOrAgentName: parsed.data.candidateOrAgentName,
        targetRole: parsed.data.targetRole,
        stage: parsed.data.stage ?? 'planned',
        summary: parsed.data.summary ?? '',
        departmentId: parsed.data.departmentId ?? null,
      })
      .returning();
    res.status(201).json({ record: created });
  } catch (error) {
    sendError(res, error, 'Failed to create HR record');
  }
});

// ---------- FINANCE ----------
app.get('/api/companies/:companyId/finance', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(financialRecords)
      .where(eq(financialRecords.companyId, ctx.company.id))
      .orderBy(desc(financialRecords.createdAt));
    res.json({ records: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch finance records');
  }
});

app.post('/api/companies/:companyId/finance', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      recordType: z.enum(['budget', 'expense', 'revenue', 'forecast']),
      category: z.string().min(2).max(100),
      title: z.string().min(2).max(160),
      amount: z.number().min(0),
      dataStatus: z.enum(['actual', 'estimated', 'simulated']),
      period: z.string().min(2).max(40),
      departmentId: z.number().int().positive().nullable().optional(),
      notes: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid financial record payload' });
      return;
    }
    const [created] = await db
      .insert(financialRecords)
      .values({
        companyId: ctx.company.id,
        recordType: parsed.data.recordType,
        category: parsed.data.category,
        title: parsed.data.title,
        amount: String(parsed.data.amount),
        dataStatus: parsed.data.dataStatus,
        period: parsed.data.period,
        departmentId: parsed.data.departmentId ?? null,
        notes: parsed.data.notes ?? '',
        approvalStatus: 'pending',
      })
      .returning();

    // Auto-create founder approval item for proposed commitments
    if (parsed.data.recordType === 'expense' || parsed.data.recordType === 'budget') {
      await db.insert(approvals).values({
        companyId: ctx.company.id,
        requestedByName: 'Finance Department (CFO)',
        category: 'budget',
        title: `Financial Approval: ${parsed.data.title}`,
        description: `${parsed.data.recordType} (${parsed.data.dataStatus}) for ${parsed.data.period}. Amount: $${parsed.data.amount.toLocaleString()}.`,
        estimatedAmount: String(parsed.data.amount),
        status: 'pending',
      });
    }

    res.status(201).json({ record: created });
  } catch (error) {
    sendError(res, error, 'Failed to create finance record');
  }
});

// ---------- CUSTOMER SUPPORT ----------
app.get('/api/companies/:companyId/support', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.companyId, ctx.company.id))
      .orderBy(desc(supportTickets.updatedAt));
    res.json({ tickets: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch support tickets');
  }
});

app.post('/api/companies/:companyId/support', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      customerName: z.string().min(2).max(120),
      customerEmail: z.string().max(140).optional(),
      subject: z.string().min(2).max(180),
      description: z.string().min(5).max(2000),
      priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ticket payload' });
      return;
    }
    const [created] = await db
      .insert(supportTickets)
      .values({
        companyId: ctx.company.id,
        customerName: parsed.data.customerName,
        customerEmail: parsed.data.customerEmail ?? '',
        subject: parsed.data.subject,
        description: parsed.data.description,
        priority: parsed.data.priority ?? 'medium',
        status: 'open',
      })
      .returning();
    res.status(201).json({ ticket: created });
  } catch (error) {
    sendError(res, error, 'Failed to create support ticket');
  }
});

app.post('/api/companies/:companyId/support/:ticketId/draft', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const ticketId = parseId(req.params.ticketId);
    if (!ticketId) {
      res.status(400).json({ error: 'Invalid ticket ID' });
      return;
    }
    const updated = await generateSupportResponse(ctx.company.id, ticketId);
    res.json({ ticket: updated });
  } catch (error) {
    sendError(res, error, 'Failed to generate support draft');
  }
});

app.patch('/api/companies/:companyId/support/:ticketId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const ticketId = parseId(req.params.ticketId);
    if (!ticketId) {
      res.status(400).json({ error: 'Invalid ticket ID' });
      return;
    }
    const schema = z.object({
      status: z.enum(['open', 'in_progress', 'escalated', 'resolved']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }
    const [updated] = await db
      .update(supportTickets)
      .set({ status: parsed.data.status, updatedAt: new Date() })
      .where(and(eq(supportTickets.id, ticketId), eq(supportTickets.companyId, ctx.company.id)))
      .returning();
    res.json({ ticket: updated });
  } catch (error) {
    sendError(res, error, 'Failed to update ticket');
  }
});

// ---------- KNOWLEDGE BASE ----------
app.get('/api/companies/:companyId/knowledge', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(knowledgeDocs)
      .where(eq(knowledgeDocs.companyId, ctx.company.id))
      .orderBy(desc(knowledgeDocs.createdAt));
    res.json({ docs: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch knowledge base');
  }
});

app.post('/api/companies/:companyId/knowledge', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      docType: z.enum(['mission', 'policy', 'requirements', 'minutes', 'report', 'decision', 'research']),
      title: z.string().min(2).max(180),
      content: z.string().min(5).max(8000),
      allowedDepartments: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid document payload' });
      return;
    }
    const [created] = await db
      .insert(knowledgeDocs)
      .values({
        companyId: ctx.company.id,
        docType: parsed.data.docType,
        title: parsed.data.title,
        content: parsed.data.content,
        allowedDepartments: parsed.data.allowedDepartments ?? ['all'],
        authorName: `${ctx.user.displayName} (Founder)`,
      })
      .returning();
    res.status(201).json({ doc: created });
  } catch (error) {
    sendError(res, error, 'Failed to save knowledge document');
  }
});

// ---------- REPORTS ----------
app.get('/api/companies/:companyId/reports', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(companyReports)
      .where(eq(companyReports.companyId, ctx.company.id))
      .orderBy(desc(companyReports.createdAt));
    res.json({ reports: rows });
  } catch (error) {
    sendError(res, error, 'Failed to fetch reports');
  }
});

app.post('/api/companies/:companyId/reports/generate', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      reportType: z.enum(['daily', 'weekly', 'monthly', 'department', 'project', 'sales', 'financial', 'risk']),
      departmentId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid report request' });
      return;
    }
    const report = await generateCompanyReport(ctx.company.id, parsed.data.reportType, parsed.data.departmentId);
    res.status(201).json({ report });
  } catch (error) {
    sendError(res, error, 'Failed to generate report');
  }
});

// ---------- ACTIVITY & EXECUTION LOGS ----------
app.get('/api/companies/:companyId/logs', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const [logs, executions] = await Promise.all([
      db
        .select()
        .from(activityLogs)
        .where(eq(activityLogs.companyId, ctx.company.id))
        .orderBy(desc(activityLogs.createdAt))
        .limit(100),
      db
        .select()
        .from(agentExecutions)
        .where(eq(agentExecutions.companyId, ctx.company.id))
        .orderBy(desc(agentExecutions.createdAt))
        .limit(50),
    ]);
    res.json({ logs, executions });
  } catch (error) {
    sendError(res, error, 'Failed to fetch logs');
  }
});

// ---------- INFRASTRUCTURE SETUP WIZARD ----------
app.get('/api/infra/status', requireAuth, async (_req, res) => {
  try {
    const report = await runInfrastructureCheck();
    res.json(report);
  } catch (error) {
    sendError(res, error, 'Failed to inspect infrastructure status');
  }
});

app.post('/api/infra/test-gemini', requireAuth, aiLimiter, async (_req, res) => {
  try {
    const result = await testGeminiConnectivity();
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Gemini connectivity test failed');
  }
});

app.post('/api/infra/test-worker', requireAuth, async (_req, res) => {
  try {
    const result = await probeWorkerHealth();
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Worker connectivity test failed');
  }
});

app.post('/api/infra/test-ollama', requireAuth, async (_req, res) => {
  try {
    const result = await testLocalAiInference();
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Local Ollama inference test failed');
  }
});

app.post('/api/infra/test-execution', requireAuth, async (_req, res) => {
  try {
    const result = await testSecureCodeExecution();
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Secure execution check failed');
  }
});

app.get('/api/infra/ollama/models', requireAuth, async (_req, res) => {
  try {
    const status = await checkOllamaStatus();
    res.json(status);
  } catch (error) {
    sendError(res, error, 'Failed to list Ollama models');
  }
});

app.put('/api/infra/ai-settings', requireAuth, async (req, res) => {
  try {
    const schema = z.object({
      providerMode: z.enum(['auto', 'ollama', 'managed_platform']).optional(),
      ollamaBaseUrl: z.string().url().optional(),
      selectedModel: z.string().max(120).optional(),
      embeddingModel: z.string().max(120).optional(),
      executionProfile: z.enum(['auto', 'low_memory', 'balanced', 'high_performance']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid AI settings payload' });
      return;
    }
    const saved = saveLocalAiSettings(parsed.data);
    res.json({ settings: saved });
  } catch (error) {
    sendError(res, error, 'Failed to save local AI settings');
  }
});

app.post('/api/infra/ollama/pull', requireAuth, async (req, res) => {
  try {
    const schema = z.object({
      model: z.string().min(2).max(120).regex(/^[a-zA-Z0-9._:/-]+$/),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Ollama model name' });
      return;
    }
    const result = await pullOllamaModel(parsed.data.model);
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Failed to pull Ollama model');
  }
});

// ---------- PHASE 3: AUTONOMOUS PRODUCT DEVELOPMENT ENGINE ----------
app.get('/api/dev/capabilities', requireAuth, (_req, res) => {
  res.json({ capabilities: detectExecutionCapabilities(true) });
});

app.get('/api/companies/:companyId/dev-projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const rows = await db
      .select()
      .from(devProjects)
      .where(eq(devProjects.companyId, ctx.company.id))
      .orderBy(desc(devProjects.updatedAt));
    res.json({ devProjects: rows, capabilities: detectExecutionCapabilities() });
  } catch (error) {
    sendError(res, error, 'Failed to list development projects');
  }
});

app.post('/api/companies/:companyId/dev-projects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      name: z.string().min(2).max(120),
      idea: z.string().min(10).max(4000),
      techStack: z.enum(['react-fastapi-sqlite', 'react-node-sqlite', 'custom']).default('react-fastapi-sqlite'),
      maxToolCallsPerStep: z.number().int().min(4).max(24).optional(),
      maxDebugRetries: z.number().int().min(0).max(3).optional(),
      autoStart: z.boolean().optional(),
      executionStyle: z.enum(['quota_smart', 'multi_turn']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid product project payload' });
      return;
    }
    const project = await createDevProject({
      companyId: ctx.company.id,
      name: parsed.data.name,
      idea: parsed.data.idea,
      techStack: parsed.data.techStack,
      maxToolCallsPerStep: parsed.data.maxToolCallsPerStep,
      maxDebugRetries: parsed.data.maxDebugRetries,
    });
    let started = false;
    if (parsed.data.autoStart) {
      const startRes =
        parsed.data.executionStyle === 'multi_turn'
          ? await startDevProjectWorkflow(ctx.company.id, project.id)
          : (() => {
              void runQuotaSmartNativeBuild(ctx.company.id, project.id).catch((err) => {
                console.error('Quota-smart native build error:', err);
              });
              return { started: true };
            })();
      started = startRes.started;
    }
    res.status(201).json({ devProject: project, started });
  } catch (error) {
    sendError(res, error, 'Failed to create development project');
  }
});

app.get('/api/companies/:companyId/dev-projects/:devProjectId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const snapshot = await getDevProjectSnapshot(ctx.company.id, devProjectId);
    if (!snapshot) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    res.json(snapshot);
  } catch (error) {
    sendError(res, error, 'Failed to load development project');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/start', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const result = await startDevProjectWorkflow(ctx.company.id, devProjectId);
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Failed to start autonomous development');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/run-native', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    res.status(202).json({ started: true, mode: 'quota_smart_native' });
    void runQuotaSmartNativeBuild(ctx.company.id, devProjectId).catch((err) => {
      console.error('Quota-smart native build error:', err);
    });
  } catch (error) {
    sendError(res, error, 'Failed to launch quota-smart native build');
  }
});

// ---------- PHASE 4: REAL AUTONOMOUS AI AGENT EXECUTION ENGINE ----------
app.get('/api/companies/:companyId/phase4/capabilities', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const report = await buildCapabilityRegistry();
    res.json(report);
  } catch (error) {
    sendError(res, error, 'Failed to load capability registry');
  }
});

app.post('/api/companies/:companyId/phase4/probe-ai', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const probe = await runLiveNativeAiProbe();
    res.json({ probe });
  } catch (error) {
    sendError(res, error, 'Live AI probe failed');
  }
});

app.get('/api/companies/:companyId/phase4/tools', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const tools = listPhase4ToolsMetadata();
    res.json({ count: tools.length, tools });
  } catch (error) {
    sendError(res, error, 'Failed to list Phase 4 tools');
  }
});

app.post('/api/companies/:companyId/phase4/run', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const schema = z.object({
      projectName: z.string().min(2).max(120),
      founderInstruction: z.string().min(10).max(4000),
      techStack: z.enum(['react-node-sqlite', 'react-fastapi-sqlite']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a project name and Founder instruction (10+ characters).' });
      return;
    }
    const state = await startPhase4AutonomousRun({
      companyId: ctx.company.id,
      projectName: parsed.data.projectName,
      founderInstruction: parsed.data.founderInstruction,
      techStack: parsed.data.techStack ?? 'react-node-sqlite',
    });
    res.status(201).json({ run: state });
  } catch (error) {
    sendError(res, error, 'Phase 4 autonomous execution failed');
  }
});

app.get('/api/companies/:companyId/phase4/runs/:devProjectId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const cached = getPhase4RunState(devProjectId);
    if (cached && cached.companyId === ctx.company.id) {
      res.json({ run: cached });
      return;
    }
    const snap = await getDevProjectSnapshot(ctx.company.id, devProjectId);
    if (!snap) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json({ snapshot: snap });
  } catch (error) {
    sendError(res, error, 'Failed to fetch Phase 4 run');
  }
});

app.post('/api/companies/:companyId/phase4/runs/:devProjectId/control', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    const action = req.body?.action;
    if (!devProjectId || (action !== 'pause' && action !== 'cancel')) {
      res.status(400).json({ error: 'Invalid control request (action must be pause or cancel).' });
      return;
    }
    const updated = controlPhase4Run(devProjectId, action);
    if (!updated || updated.companyId !== ctx.company.id) {
      res.status(404).json({ error: 'Active Phase 4 run not found in runtime memory.' });
      return;
    }
    res.json({ run: updated });
  } catch (error) {
    sendError(res, error, 'Failed to control Phase 4 run');
  }
});

app.get('/api/companies/:companyId/phase4/runs/:devProjectId/supabase-bundle', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid project ID' });
      return;
    }
    const bundle = await buildPhase4SupabaseBundle(ctx.company.id, devProjectId);
    if (!bundle) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ bundle });
  } catch (error) {
    sendError(res, error, 'Failed to build Supabase sync bundle');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/pause', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const updated = await pauseDevProject(ctx.company.id, devProjectId);
    res.json({ devProject: updated });
  } catch (error) {
    sendError(res, error, 'Failed to pause project');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/resume', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const result = await startDevProjectWorkflow(ctx.company.id, devProjectId);
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Failed to resume project');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/cancel', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const updated = await cancelDevProject(ctx.company.id, devProjectId);
    res.json({ devProject: updated });
  } catch (error) {
    sendError(res, error, 'Failed to cancel project');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/steps/:stageKey/retry', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    const stageKey = String(req.params.stageKey ?? '').trim();
    if (!devProjectId || !stageKey) {
      res.status(400).json({ error: 'Invalid retry request' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const result = await retryDevWorkflowStep(ctx.company.id, devProjectId, stageKey);
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Failed to retry workflow step');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/change-request', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    const schema = z.object({ requirements: z.string().min(5).max(3000) });
    const parsed = schema.safeParse(req.body);
    if (!devProjectId || !parsed.success) {
      res.status(400).json({ error: 'Invalid change request' });
      return;
    }
    const [updated] = await db
      .update(devProjects)
      .set({ requirementsOverride: parsed.data.requirements, updatedAt: new Date() })
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    res.json({ devProject: updated });
  } catch (error) {
    sendError(res, error, 'Failed to save change request');
  }
});

app.get('/api/companies/:companyId/dev-projects/:devProjectId/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    res.json({ files: listWorkspaceFiles(devProjectId, '.', false) });
  } catch (error) {
    sendError(res, error, 'Failed to list workspace files');
  }
});

app.get('/api/companies/:companyId/dev-projects/:devProjectId/file', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    const relPath = typeof req.query['path'] === 'string' ? req.query['path'] : '';
    if (!devProjectId || !relPath) {
      res.status(400).json({ error: 'Missing file path' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const file = readWorkspaceFile(devProjectId, relPath, 200000);
    const versions = await getFileVersionHistory(devProjectId, relPath);
    res.json({ file, versions });
  } catch (error) {
    sendError(res, error, 'Failed to read workspace file');
  }
});

app.put('/api/companies/:companyId/dev-projects/:devProjectId/file', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    const schema = z.object({
      path: z.string().min(1).max(300),
      content: z.string().max(500000),
      changeSummary: z.string().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!devProjectId || !parsed.success) {
      res.status(400).json({ error: 'Invalid file save payload' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const saved = await writeWorkspaceFile({
      devProjectId,
      companyId: ctx.company.id,
      relPath: parsed.data.path,
      content: parsed.data.content,
      authorAgent: 'Founder',
      changeSummary: parsed.data.changeSummary ?? 'Edited by Founder',
      stageKey: 'founder',
    });
    res.json({ saved });
  } catch (error) {
    sendError(res, error, 'Failed to save file');
  }
});

app.get('/api/companies/:companyId/dev-projects/:devProjectId/git-diff', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const diff = await runProjectGitDiff(ctx.company.id, devProjectId, 'Founder');
    res.json(diff);
  } catch (error) {
    sendError(res, error, 'Failed to run git diff');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const result = await runProjectVerification(ctx.company.id, devProjectId, 'Founder');
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Failed to run verification');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/preview/start', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const session = await startPreviewSession(ctx.company.id, devProjectId, 'Founder');
    res.json({ session });
  } catch (error) {
    sendError(res, error, 'Failed to start preview');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/preview/stop', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const session = await stopPreviewSession(ctx.company.id, devProjectId, 'Founder');
    res.json({ session });
  } catch (error) {
    sendError(res, error, 'Failed to stop preview');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/preview/health', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const health = await checkPreviewHealth(ctx.company.id, devProjectId, 'Founder');
    res.json(health);
  } catch (error) {
    sendError(res, error, 'Failed to check preview health');
  }
});

app.get('/api/companies/:companyId/dev-projects/:devProjectId/export', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const [owned] = await db
      .select()
      .from(devProjects)
      .where(and(eq(devProjects.id, devProjectId), eq(devProjects.companyId, ctx.company.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Development project not found' });
      return;
    }
    const { filename, buffer } = createWorkspaceZip(devProjectId, owned.slug);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error, 'Failed to export workspace');
  }
});

app.post('/api/companies/:companyId/dev-projects/:devProjectId/request-deploy', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ctx = await resolveCompany(req, res);
    if (!ctx) return;
    const devProjectId = parseId(req.params.devProjectId);
    if (!devProjectId) {
      res.status(400).json({ error: 'Invalid dev project ID' });
      return;
    }
    const approval = await requestDeploymentApproval(ctx.company.id, devProjectId);
    res.status(201).json({ approval });
  } catch (error) {
    sendError(res, error, 'Failed to request deployment approval');
  }
});

// Serverless-compatible API endpoints shared with Vercel deployment
const wrapServerless =
  (fn: (req: ServerlessRequest, res: ServerlessResponse) => Promise<void>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    void fn(req as unknown as ServerlessRequest, res as unknown as ServerlessResponse).catch(next);
  };

app.all('/api/capabilities', wrapServerless(handleCapabilities));
app.all('/api/ai/probe', wrapServerless(handleAiProbe));
app.all('/api/ai/step', wrapServerless(handleAiStep));
app.all('/api/ai/ceo-plan', wrapServerless(handleAiCeoPlan));
app.all('/api/ai/generate-team', wrapServerless(handleGenerateTeam));
app.all('/api/workflows/start', wrapServerless(handleWorkflowStart));
app.all('/api/workflows/resume', wrapServerless(handleWorkflowResume));
app.all('/api/workflows/step', wrapServerless(handleAiStep));
app.all('/api/worker/tick', wrapServerless(handleWorkerTick));

// Strict JSON 404 catch-all so /api/* never falls through to Vite source serving or SPA index.html
app.use('/api', (req, res) => {
  const requestId = getRequestId(req as unknown as ServerlessRequest);
  res.setHeader('X-Request-Id', requestId);
  res.status(404).json({
    ok: false,
    success: false,
    requestId,
    code: 'API_ENDPOINT_MISSING',
    error: `API endpoint "${req.originalUrl}" not found.`,
  });
});

// Global JSON error handler for malformed payloads or unexpected middleware errors
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.path.startsWith('/api')) {
    const requestId = getRequestId(req as unknown as ServerlessRequest);
    console.error('Unhandled API error:', requestId, err);
    const status = typeof (err as { status?: number })?.status === 'number'
      ? (err as { status: number }).status
      : 500;
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    res.setHeader('X-Request-Id', requestId);
    res.status(status).json({
      ok: false,
      success: false,
      requestId,
      code: status === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR',
      error: message,
    });
    return;
  }
  next(err);
});

// ---------- STATIC / VITE ----------
const PORT = Number(process.env['PORT'] ?? 3000);
const isProduction = process.env['NODE_ENV'] === 'production';

async function startServer() {
  const httpServer = http.createServer(app);
  setupWebSocketServer(httpServer);

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoCompany server listening on http://0.0.0.0:${PORT}`);
    void recoverInterruptedDevProjects().catch((err) => {
      console.error('Failed to recover interrupted dev projects:', err);
    });
  });
}

startServer().catch((err) => {
  console.error('Failed to start AutoCompany server:', err);
  process.exit(1);
});
