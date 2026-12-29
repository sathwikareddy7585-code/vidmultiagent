import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agentExecutions,
  agents,
  approvals,
  communications,
  companies,
  companyReports,
  departments,
  knowledgeDocs,
  tasks,
} from '../db/schema.ts';
import { buildAgentSystemPrompt, DEPARTMENT_BLUEPRINTS } from './blueprints.ts';
import { recordActivity } from './dbHelpers.ts';
import { generateStructuredJSON, sanitizePromptInput } from './gemini.ts';
import { broadcastCompanyEvent } from './ws.ts';

export const PHASE2_LIMITS = {
  maxChainHops: 9,
  maxAgentTimeoutMs: 45000,
  maxRevisions: 1,
  maxDynamicEmployeesPerCall: 3,
} as const;

export interface ChainStepRecord {
  hop: number;
  stage:
    | 'founder_directive'
    | 'ceo_delegation'
    | 'department_head_breakdown'
    | 'team_lead_assignment'
    | 'employee_execution'
    | 'team_lead_review'
    | 'employee_revision'
    | 'department_report'
    | 'ceo_synthesis';
  actorName: string;
  actorRole: string;
  targetName: string;
  summary: string;
  outputPreview: string;
  status: 'completed' | 'failed';
  durationMs: number;
  retryCount: number;
  communicationId?: number;
  executionId?: number;
  verdict?: string;
  isRealGemini: boolean;
}

export interface ChainRunTrace {
  companyId: number;
  directive: string;
  status: 'completed' | 'failed' | 'paused';
  department: { id: number; name: string; code: string };
  participants: {
    ceo: string;
    head: string;
    lead: string;
    employee: string;
  };
  taskId: number | null;
  taskStatus: string | null;
  reviewVerdict: string | null;
  revisionCount: number;
  reportId: number | null;
  approvalId: number | null;
  totalDurationMs: number;
  steps: ChainStepRecord[];
  errorMessage?: string;
}

async function getActiveCompany(companyId: number) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error('Company not found.');
  if (company.workflowStatus === 'paused') {
    throw new Error('Company workflows are paused by the Founder. Resume workflows to run AI agents.');
  }
  return company;
}

async function getScopedKnowledge(companyId: number, deptSlug?: string) {
  const docs = await db
    .select()
    .from(knowledgeDocs)
    .where(eq(knowledgeDocs.companyId, companyId))
    .orderBy(desc(knowledgeDocs.createdAt))
    .limit(10);

  return docs
    .filter((d) => {
      const allowed = d.allowedDepartments ?? ['all'];
      return allowed.includes('all') || (deptSlug ? allowed.includes(deptSlug) : false);
    })
    .slice(0, 5)
    .map((d) => `[${d.docType.toUpperCase()}] ${d.title}: ${d.content.slice(0, 450)}`)
    .join('\n\n');
}

async function setAgentWorking(agentId: number, summary: string, status: 'busy' | 'active') {
  try {
    await db
      .update(agents)
      .set({ status, currentTaskSummary: summary.slice(0, 220) })
      .where(eq(agents.id, agentId));
  } catch (err) {
    console.error('Failed to update agent working state:', err);
  }
}

async function logExec(params: {
  companyId: number;
  agentId?: number | null;
  agentName: string;
  workflowName: string;
  status: 'completed' | 'failed' | 'timeout';
  inputSummary: string;
  outputSummary: string;
  durationMs: number;
  retryCount: number;
  errorMessage?: string;
}): Promise<number> {
  const [row] = await db
    .insert(agentExecutions)
    .values({
      companyId: params.companyId,
      agentId: params.agentId ?? null,
      agentName: params.agentName,
      workflowName: params.workflowName,
      status: params.status,
      inputSummary: params.inputSummary.slice(0, 400),
      outputSummary: params.outputSummary.slice(0, 600),
      durationMs: params.durationMs,
      retryCount: params.retryCount,
      errorMessage: params.errorMessage ?? null,
    })
    .returning();
  return row.id;
}

async function logComm(params: {
  companyId: number;
  senderAgentId?: number | null;
  senderName: string;
  receiverAgentId?: number | null;
  receiverDepartmentId?: number | null;
  receiverLabel: string;
  messageType:
    | 'task_assignment'
    | 'task_completion'
    | 'approval_request'
    | 'progress_update'
    | 'issue_report'
    | 'meeting_invitation'
    | 'cross_department_request'
    | 'escalation';
  relatedTaskId?: number | null;
  priority: 'low' | 'medium' | 'high' | 'critical';
  content: string;
  responseStatus?: 'sent' | 'acknowledged' | 'resolved' | 'escalated';
  hopCount: number;
}): Promise<number> {
  const [row] = await db
    .insert(communications)
    .values({
      companyId: params.companyId,
      senderAgentId: params.senderAgentId ?? null,
      senderName: params.senderName,
      receiverAgentId: params.receiverAgentId ?? null,
      receiverDepartmentId: params.receiverDepartmentId ?? null,
      receiverLabel: params.receiverLabel,
      messageType: params.messageType,
      relatedTaskId: params.relatedTaskId ?? null,
      priority: params.priority,
      content: params.content,
      responseStatus: params.responseStatus ?? 'sent',
      hopCount: params.hopCount,
    })
    .returning();
  broadcastCompanyEvent(params.companyId, 'comm:created', { id: row.id, hopCount: params.hopCount });
  return row.id;
}

/**
 * Idempotently verifies and restores any missing standard departments & reporting links
 * without touching existing departments or agents.
 */
export async function ensureDepartmentCoverage(companyId: number) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error('Company not found.');

  const existingDepts = await db.select().from(departments).where(eq(departments.companyId, companyId));
  const existingAgents = await db.select().from(agents).where(eq(agents.companyId, companyId));
  const ceo = existingAgents.find((a) => a.tier === 'ceo');
  const addedDepartments: string[] = [];
  const addedAgents: string[] = [];

  for (const bp of DEPARTMENT_BLUEPRINTS) {
    let dept = existingDepts.find((d) => d.slug === bp.slug || d.code === bp.code);
    if (!dept) {
      const [inserted] = await db
        .insert(departments)
        .values({
          companyId,
          name: bp.name,
          slug: bp.slug,
          code: bp.code,
          description: bp.description,
          objectives: bp.objectives,
          budgetAllocated: bp.budgetAllocated,
          isRecommended: false,
          kpiSummary: 'Baseline KPI targets awaiting CEO strategic review',
        })
        .returning();
      dept = inserted;
      addedDepartments.push(bp.name);
    }

    let head = dept.headAgentId
      ? existingAgents.find((a) => a.id === dept!.headAgentId)
      : existingAgents.find((a) => a.departmentId === dept!.id && (a.tier === 'executive' || a.tier === 'head'));

    if (!head) {
      const [insertedHead] = await db
        .insert(agents)
        .values({
          companyId,
          departmentId: dept.id,
          employeeCode: `${bp.code}-HEAD`,
          name: bp.headName,
          designation: bp.headTitle,
          tier: bp.headTier,
          managerAgentId: ceo?.id ?? null,
          responsibilities: `Lead ${bp.name}. ${bp.objectives}`,
          skills: bp.headSkills,
          systemPrompt: buildAgentSystemPrompt({
            companyName: company.name,
            industry: company.industry,
            designation: bp.headTitle,
            departmentName: bp.name,
            responsibilities: `Lead ${bp.name}. ${bp.objectives}`,
            tier: bp.headTier,
          }),
          status: 'active',
          currentTaskSummary: `Aligning ${bp.name} objectives`,
          performanceHistory: [],
        })
        .returning();
      head = insertedHead;
      addedAgents.push(`${head.name} (${head.designation})`);
    }

    let lead = dept.teamLeadAgentId
      ? existingAgents.find((a) => a.id === dept!.teamLeadAgentId)
      : existingAgents.find((a) => a.departmentId === dept!.id && a.tier === 'lead');

    if (!lead) {
      const [insertedLead] = await db
        .insert(agents)
        .values({
          companyId,
          departmentId: dept.id,
          employeeCode: `${bp.code}-LEAD`,
          name: bp.leadName,
          designation: bp.leadTitle,
          tier: 'lead',
          managerAgentId: head.id,
          responsibilities: `Coordinate daily work in ${bp.name}, break objectives into tasks, review employee outputs, and escalate blockers to ${bp.headTitle}.`,
          skills: bp.leadSkills,
          systemPrompt: buildAgentSystemPrompt({
            companyName: company.name,
            industry: company.industry,
            designation: bp.leadTitle,
            departmentName: bp.name,
            responsibilities: `Bridge ${bp.headTitle} and team members; decompose goals into tasks, review deliverables, and report progress.`,
            tier: 'lead',
          }),
          status: 'active',
          currentTaskSummary: 'Ready to assign sprint tasks',
          performanceHistory: [],
        })
        .returning();
      lead = insertedLead;
      addedAgents.push(`${lead.name} (${lead.designation})`);
    }

    if (dept.headAgentId !== head.id || dept.teamLeadAgentId !== lead.id) {
      await db
        .update(departments)
        .set({ headAgentId: head.id, teamLeadAgentId: lead.id })
        .where(eq(departments.id, dept.id));
    }

    const deptEmployees = existingAgents.filter((a) => a.departmentId === dept!.id && a.tier === 'employee');
    if (deptEmployees.length === 0) {
      for (let i = 0; i < bp.employees.length; i++) {
        const emp = bp.employees[i];
        const [empRow] = await db
          .insert(agents)
          .values({
            companyId,
            departmentId: dept.id,
            employeeCode: `${bp.code}-${String(i + 1).padStart(2, '0')}`,
            name: emp.name,
            designation: emp.designation,
            tier: 'employee',
            managerAgentId: lead.id,
            responsibilities: emp.responsibilities,
            skills: emp.skills,
            systemPrompt: buildAgentSystemPrompt({
              companyName: company.name,
              industry: company.industry,
              designation: emp.designation,
              departmentName: bp.name,
              responsibilities: emp.responsibilities,
              tier: 'employee',
            }),
            status: 'active',
            currentTaskSummary: 'Available for task assignment',
            performanceHistory: [],
          })
          .returning();
        addedAgents.push(`${empRow.name} (${empRow.designation})`);
      }
    }
  }

  if (addedDepartments.length > 0 || addedAgents.length > 0) {
    await recordActivity({
      companyId,
      actorType: 'system',
      actorName: 'AutoCompany Orchestrator',
      action: 'organization_coverage_repaired',
      entityType: 'company',
      entityId: companyId,
      details: `Added ${addedDepartments.length} missing department(s) and ${addedAgents.length} missing role(s) with proper reporting links.`,
    });
    broadcastCompanyEvent(companyId, 'company:updated', { companyId });
  }

  return { addedDepartments, addedAgents };
}

/**
 * Dynamically generate specialized AI employee profiles via Gemini API
 * tailored to the company's industry, product vision, and target department.
 */
export async function generateSpecializedEmployees(
  companyId: number,
  departmentId: number,
  count = 2,
  focusArea?: string,
) {
  const company = await getActiveCompany(companyId);
  const safeCount = Math.max(1, Math.min(PHASE2_LIMITS.maxDynamicEmployeesPerCall, Math.round(count)));

  const [dept] = await db
    .select()
    .from(departments)
    .where(and(eq(departments.id, departmentId), eq(departments.companyId, companyId)))
    .limit(1);
  if (!dept) throw new Error('Department not found.');

  const deptAgents = await db
    .select()
    .from(agents)
    .where(and(eq(agents.companyId, companyId), eq(agents.departmentId, departmentId)));

  const lead = deptAgents.find((a) => a.id === dept.teamLeadAgentId) ?? deptAgents.find((a) => a.tier === 'lead');
  const head = deptAgents.find((a) => a.id === dept.headAgentId) ?? deptAgents.find((a) => a.tier === 'executive' || a.tier === 'head');
  const managerId = lead?.id ?? head?.id ?? null;

  const existingRoles = deptAgents.map((a) => a.designation).join(', ') || 'None yet';

  const schema = {
    type: 'object',
    properties: {
      employees: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            designation: { type: 'string' },
            skills: { type: 'array', items: { type: 'string' } },
            responsibilities: { type: 'string' },
            systemPrompt: { type: 'string', description: 'Unique role-specific system prompt referencing company domain, deliverables, and Founder approval rules.' },
          },
          required: ['name', 'designation', 'skills', 'responsibilities', 'systemPrompt'],
        },
      },
      staffingRationale: { type: 'string' },
    },
    required: ['employees', 'staffingRationale'],
  };

  const res = await generateStructuredJSON<{
    employees: Array<{
      name: string;
      designation: string;
      skills: string[];
      responsibilities: string;
      systemPrompt: string;
    }>;
    staffingRationale: string;
  }>({
    systemInstruction: `You are the Chief Human Resources Officer (CHRO) of ${company.name} (${company.industry}). Design realistic, non-redundant virtual AI employee profiles with unique, tailored system prompts. Every prompt must enforce Founder approval gates and prohibit fabricating executed code or actual revenue.`,
    input: [
      `Company: ${sanitizePromptInput(company.name)} (${sanitizePromptInput(company.industry)})`,
      `Product Idea: ${sanitizePromptInput(company.initialIdea)}`,
      `Target Customers: ${sanitizePromptInput(company.targetCustomers)}`,
      `Department: ${dept.name} (${dept.code}) — ${dept.description}`,
      `Department Objectives: ${dept.objectives}`,
      `Existing Roles in Department (do NOT duplicate): ${existingRoles}`,
      focusArea ? `Requested Focus Area: ${sanitizePromptInput(focusArea, 500)}` : '',
      `Generate exactly ${safeCount} specialized AI employee profile(s) reporting to ${lead?.name ?? head?.name ?? 'Department Management'}.`,
    ].filter(Boolean).join('\n'),
    schema,
    thinkingLevel: 'low',
    timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
    label: `dynamic-employees-${dept.code}`,
  });

  const created = [];
  const startIdx = deptAgents.filter((a) => a.tier === 'employee').length + 1;

  for (let i = 0; i < res.data.employees.slice(0, safeCount).length; i++) {
    const emp = res.data.employees[i];
    const code = `${dept.code}-D${String(startIdx + i).padStart(2, '0')}`;
    const finalPrompt = [
      emp.systemPrompt.trim(),
      'Mandatory Governance Rules: The human Founder is the highest authority. Label simulated/estimated figures explicitly. Never claim unexecuted code has run.',
    ].join('\n\n');

    const [row] = await db
      .insert(agents)
      .values({
        companyId,
        departmentId: dept.id,
        employeeCode: code,
        name: emp.name.trim(),
        designation: emp.designation.trim(),
        tier: 'employee',
        managerAgentId: managerId,
        responsibilities: emp.responsibilities.trim(),
        skills: emp.skills.slice(0, 6),
        systemPrompt: finalPrompt,
        status: 'active',
        currentTaskSummary: 'Dynamically provisioned — ready for task assignment',
        performanceHistory: [
          {
            period: new Date().toISOString().slice(0, 10),
            note: `Profile dynamically generated by Gemini CHRO for ${dept.name}`,
            rating: 'Onboarded',
          },
        ],
      })
      .returning();
    created.push(row);
  }

  await logExec({
    companyId,
    agentName: 'CHRO Agent',
    workflowName: 'generate_specialized_employees',
    status: 'completed',
    inputSummary: `Generate ${safeCount} employee(s) for ${dept.name}${focusArea ? ` (${focusArea})` : ''}`,
    outputSummary: created.map((c) => `${c.name} (${c.designation})`).join(', '),
    durationMs: res.durationMs,
    retryCount: res.retryCount,
  });

  await logComm({
    companyId,
    senderName: 'CHRO Agent',
    receiverAgentId: lead?.id ?? head?.id ?? null,
    receiverDepartmentId: dept.id,
    receiverLabel: `${dept.name} (${lead?.name ?? head?.name ?? 'Lead'})`,
    messageType: 'progress_update',
    priority: 'medium',
    content: `Provisioned ${created.length} specialized AI employee(s): ${created.map((c) => `${c.name} — ${c.designation}`).join('; ')}. Rationale: ${res.data.staffingRationale}`,
    hopCount: 1,
  });

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: 'CHRO Agent',
    action: 'dynamic_employees_generated',
    entityType: 'department',
    entityId: dept.id,
    details: `Generated ${created.length} specialized AI employee profile(s) in ${dept.name} using Gemini.`,
  });

  broadcastCompanyEvent(companyId, 'agents:updated', { departmentId: dept.id, count: created.length });
  return { employees: created, rationale: res.data.staffingRationale, durationMs: res.durationMs, retryCount: res.retryCount };
}

/**
 * Real Gemini Team Lead review of an existing submitted task.
 */
export async function reviewTaskByTeamLead(companyId: number, taskId: number) {
  const company = await getActiveCompany(companyId);
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.companyId, companyId)))
    .limit(1);
  if (!task) throw new Error('Task not found.');
  if (!task.resultOutput || task.resultOutput.trim().length === 0) {
    throw new Error('Task has no submitted output to review yet. Execute the task with an AI agent first.');
  }

  const allAgents = await db.select().from(agents).where(eq(agents.companyId, companyId));
  const assignee = allAgents.find((a) => a.id === task.assigneeAgentId);
  const dept = task.departmentId
    ? (await db.select().from(departments).where(eq(departments.id, task.departmentId)).limit(1))[0]
    : undefined;
  const reviewer =
    allAgents.find((a) => a.id === task.reviewerAgentId) ??
    allAgents.find((a) => a.id === dept?.teamLeadAgentId) ??
    allAgents.find((a) => a.departmentId === task.departmentId && a.tier === 'lead') ??
    allAgents.find((a) => a.tier === 'ceo');

  if (!reviewer) throw new Error('No Team Lead or reviewer agent available.');

  await setAgentWorking(reviewer.id, `Reviewing task: ${task.title}`, 'busy');
  try {
    const schema = {
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['approved', 'needs_revision', 'rejected'] },
        qualitySummary: { type: 'string' },
        strengths: { type: 'array', items: { type: 'string' } },
        revisionFeedback: { type: 'string' },
      },
      required: ['verdict', 'qualitySummary', 'strengths', 'revisionFeedback'],
    };

    const res = await generateStructuredJSON<{
      verdict: 'approved' | 'needs_revision' | 'rejected';
      qualitySummary: string;
      strengths: string[];
      revisionFeedback: string;
    }>({
      systemInstruction: reviewer.systemPrompt,
      input: [
        `Review this task deliverable submitted by ${assignee?.name ?? 'AI Employee'} (${assignee?.designation ?? 'Specialist'}) for ${company.name}.`,
        `Task Title: ${sanitizePromptInput(task.title)}`,
        `Instructions: ${sanitizePromptInput(task.description)}`,
        `Submitted Output:\n${sanitizePromptInput(task.resultOutput, 16000)}`,
        'Return a candid, practical engineering/business review verdict.',
      ].join('\n\n'),
      schema,
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: `lead-review-${taskId}`,
    });

    const nextStatus =
      res.data.verdict === 'approved'
        ? 'completed'
        : res.data.verdict === 'rejected'
          ? 'rejected'
          : 'in_progress';

    const notes = [
      `Verdict: ${res.data.verdict.toUpperCase()} (${reviewer.name}, ${reviewer.designation})`,
      res.data.qualitySummary,
      res.data.strengths.length ? `Strengths: ${res.data.strengths.join('; ')}` : '',
      res.data.revisionFeedback ? `Feedback: ${res.data.revisionFeedback}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const [updatedTask] = await db
      .update(tasks)
      .set({ status: nextStatus, reviewNotes: notes, reviewerAgentId: reviewer.id, updatedAt: new Date() })
      .where(eq(tasks.id, taskId))
      .returning();

    await logComm({
      companyId,
      senderAgentId: reviewer.id,
      senderName: `${reviewer.name} (${reviewer.designation})`,
      receiverAgentId: assignee?.id ?? null,
      receiverDepartmentId: task.departmentId,
      receiverLabel: assignee ? `${assignee.name} (${assignee.designation})` : 'Assignee',
      messageType: 'progress_update',
      relatedTaskId: taskId,
      priority: task.priority as 'low' | 'medium' | 'high' | 'critical',
      content: `Task review [${res.data.verdict}]: ${res.data.qualitySummary}${res.data.revisionFeedback ? ` | Feedback: ${res.data.revisionFeedback}` : ''}`,
      responseStatus: res.data.verdict === 'approved' ? 'resolved' : 'acknowledged',
      hopCount: 2,
    });

    await logExec({
      companyId,
      agentId: reviewer.id,
      agentName: reviewer.name,
      workflowName: 'team_lead_review',
      status: 'completed',
      inputSummary: `Review "${task.title}"`,
      outputSummary: `${res.data.verdict}: ${res.data.qualitySummary}`,
      durationMs: res.durationMs,
      retryCount: res.retryCount,
    });

    await recordActivity({
      companyId,
      actorType: 'agent',
      actorName: `${reviewer.name} (${reviewer.designation})`,
      action: 'task_reviewed',
      entityType: 'task',
      entityId: taskId,
      details: `Team Lead reviewed "${task.title}" with verdict: ${res.data.verdict}.`,
    });

    broadcastCompanyEvent(companyId, 'task:updated', { taskId, status: nextStatus });
    return { task: updatedTask, review: res.data, durationMs: res.durationMs, retryCount: res.retryCount };
  } finally {
    await setAgentWorking(reviewer.id, 'Available after task review', 'active');
  }
}

/**
 * PHASE 2 END-TO-END REAL AI CHAIN OF COMMAND:
 * Founder → CEO → Department Head → Team Lead → AI Employee → Task Result
 *   → Team Lead Review (+ max 1 bounded revision) → Department Report → CEO Synthesis
 */
export async function runChainOfCommandWorkflow(
  companyId: number,
  founderDirective: string,
  preferredDepartmentId?: number | null,
): Promise<ChainRunTrace> {
  const startedAt = Date.now();
  const cleanDirective = sanitizePromptInput(founderDirective, 2000);
  if (cleanDirective.length < 10) {
    throw new Error('Please provide a clearer founder directive (at least 10 characters).');
  }

  const company = await getActiveCompany(companyId);
  const allDepts = await db.select().from(departments).where(eq(departments.companyId, companyId));
  const allAgents = await db.select().from(agents).where(eq(agents.companyId, companyId));

  const ceo = allAgents.find((a) => a.tier === 'ceo' && a.status !== 'inactive');
  if (!ceo) throw new Error('No active CEO agent found. Provision organization first.');
  if (allDepts.length === 0) throw new Error('No departments found.');

  const steps: ChainStepRecord[] = [];
  let hop = 0;

  const emitStep = (step: ChainStepRecord) => {
    steps.push(step);
    broadcastCompanyEvent(companyId, 'chain:step', {
      hop: step.hop,
      stage: step.stage,
      actorName: step.actorName,
      status: step.status,
    });
  };

  // Hop 0: Founder Directive
  const founderCommId = await logComm({
    companyId,
    senderName: 'Founder',
    receiverAgentId: ceo.id,
    receiverLabel: `${ceo.name} (CEO)`,
    messageType: 'task_assignment',
    priority: 'high',
    content: cleanDirective,
    hopCount: hop,
  });

  emitStep({
    hop,
    stage: 'founder_directive',
    actorName: 'Human Founder',
    actorRole: 'Highest Authority',
    targetName: `${ceo.name} (CEO)`,
    summary: 'Issued top-level business directive to CEO.',
    outputPreview: cleanDirective,
    status: 'completed',
    durationMs: 0,
    retryCount: 0,
    communicationId: founderCommId,
    isRealGemini: false,
  });

  // Hop 1: CEO Delegation (Gemini)
  await getActiveCompany(companyId); // Abort if Founder paused
  hop = 1;
  await setAgentWorking(ceo.id, 'Evaluating Founder directive and delegating to Department Head', 'busy');
  let targetDept = preferredDepartmentId
    ? allDepts.find((d) => d.id === preferredDepartmentId)
    : undefined;

  let ceoDelegation: {
    departmentName: string;
    executiveBrief: string;
    successCriteria: string[];
    priority: 'low' | 'medium' | 'high' | 'critical';
    requiresFounderApproval: boolean;
    approvalReason: string;
  };
  let ceoExecId = 0;
  let ceoCommId = 0;

  try {
    const deptOptions = allDepts.map((d) => `${d.name} (${d.code})`).join(', ');
    const ceoRes = await generateStructuredJSON<typeof ceoDelegation>({
      systemInstruction: ceo.systemPrompt,
      input: [
        `Company: ${company.name} (${company.industry})`,
        `Product Idea: ${company.initialIdea}`,
        `Founder Directive: ${cleanDirective}`,
        `Available Departments: ${deptOptions}`,
        targetDept
          ? `Delegate specifically to department: ${targetDept.name}.`
          : 'Select the SINGLE most appropriate department to execute this directive.',
        'Delegate clearly rather than doing the department work yourself. Flag if any major decision requires explicit Founder approval.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          departmentName: { type: 'string' },
          executiveBrief: { type: 'string' },
          successCriteria: { type: 'array', items: { type: 'string' } },
          priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
          requiresFounderApproval: { type: 'boolean' },
          approvalReason: { type: 'string' },
        },
        required: [
          'departmentName',
          'executiveBrief',
          'successCriteria',
          'priority',
          'requiresFounderApproval',
          'approvalReason',
        ],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-ceo-delegation',
    });

    ceoDelegation = ceoRes.data;
    if (!targetDept) {
      targetDept =
        allDepts.find(
          (d) =>
            d.name.toLowerCase().includes(ceoDelegation.departmentName.toLowerCase()) ||
            ceoDelegation.departmentName.toLowerCase().includes(d.name.toLowerCase()),
        ) ??
        allDepts.find((d) => d.slug === 'product-management') ??
        allDepts[0];
    }

    const deptAgents = allAgents.filter((a) => a.departmentId === targetDept!.id && a.status !== 'inactive');
    const deptHead =
      deptAgents.find((a) => a.id === targetDept!.headAgentId) ??
      deptAgents.find((a) => a.tier === 'executive' || a.tier === 'head') ??
      ceo;

    ceoExecId = await logExec({
      companyId,
      agentId: ceo.id,
      agentName: ceo.name,
      workflowName: 'phase2_ceo_delegation',
      status: 'completed',
      inputSummary: cleanDirective,
      outputSummary: `Delegated to ${targetDept.name} (${deptHead.name}): ${ceoDelegation.executiveBrief}`,
      durationMs: ceoRes.durationMs,
      retryCount: ceoRes.retryCount,
    });

    ceoCommId = await logComm({
      companyId,
      senderAgentId: ceo.id,
      senderName: `${ceo.name} (CEO)`,
      receiverAgentId: deptHead.id,
      receiverDepartmentId: targetDept.id,
      receiverLabel: `${deptHead.name} (${deptHead.designation})`,
      messageType: 'task_assignment',
      priority: ceoDelegation.priority,
      content: `${ceoDelegation.executiveBrief}\nSuccess criteria: ${ceoDelegation.successCriteria.join('; ')}`,
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'ceo_delegation',
      actorName: ceo.name,
      actorRole: ceo.designation,
      targetName: `${deptHead.name} (${targetDept.name})`,
      summary: `Delegated directive to ${targetDept.name}.`,
      outputPreview: ceoDelegation.executiveBrief,
      status: 'completed',
      durationMs: ceoRes.durationMs,
      retryCount: ceoRes.retryCount,
      communicationId: ceoCommId,
      executionId: ceoExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(ceo.id, 'Monitoring delegated executive directive', 'active');
  }

  // Resolve department hierarchy strictly from DB
  const deptAgents = allAgents.filter((a) => a.departmentId === targetDept!.id && a.status !== 'inactive');
  const head =
    deptAgents.find((a) => a.id === targetDept!.headAgentId) ??
    deptAgents.find((a) => a.tier === 'executive' || a.tier === 'head');
  const lead =
    deptAgents.find((a) => a.id === targetDept!.teamLeadAgentId) ??
    deptAgents.find((a) => a.tier === 'lead');
  const employeePool = deptAgents.filter((a) => a.tier === 'employee');

  if (!head || !lead || employeePool.length === 0) {
    throw new Error(
      `Department "${targetDept.name}" is missing an active Head, Team Lead, or AI Employee. Use Repair Coverage or generate specialized employees first.`,
    );
  }

  // Hop 2: Department Head Breakdown (Gemini)
  await getActiveCompany(companyId);
  hop = 2;
  await setAgentWorking(head.id, `Translating CEO directive for ${targetDept.name}`, 'busy');
  let headPlan: { departmentObjective: string; leadInstructions: string; riskNote: string };
  try {
    const headRes = await generateStructuredJSON<typeof headPlan>({
      systemInstruction: head.systemPrompt,
      input: [
        `CEO Delegation from ${ceo.name}: ${ceoDelegation.executiveBrief}`,
        `Success Criteria: ${ceoDelegation.successCriteria.join('; ')}`,
        `Your Team Lead is ${lead.name} (${lead.designation}). Available AI employees: ${employeePool.map((e) => `${e.name} (${e.designation})`).join(', ')}.`,
        'Break the CEO directive into a sharp operational brief for your Team Lead. Do not perform the specialist task yourself.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          departmentObjective: { type: 'string' },
          leadInstructions: { type: 'string' },
          riskNote: { type: 'string' },
        },
        required: ['departmentObjective', 'leadInstructions', 'riskNote'],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-head-breakdown',
    });
    headPlan = headRes.data;

    const headExecId = await logExec({
      companyId,
      agentId: head.id,
      agentName: head.name,
      workflowName: 'phase2_department_head_breakdown',
      status: 'completed',
      inputSummary: ceoDelegation.executiveBrief,
      outputSummary: headPlan.departmentObjective,
      durationMs: headRes.durationMs,
      retryCount: headRes.retryCount,
    });

    const headCommId = await logComm({
      companyId,
      senderAgentId: head.id,
      senderName: `${head.name} (${head.designation})`,
      receiverAgentId: lead.id,
      receiverDepartmentId: targetDept.id,
      receiverLabel: `${lead.name} (${lead.designation})`,
      messageType: 'task_assignment',
      priority: ceoDelegation.priority,
      content: `Objective: ${headPlan.departmentObjective}\nInstructions: ${headPlan.leadInstructions}\nRisk watch: ${headPlan.riskNote}`,
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'department_head_breakdown',
      actorName: head.name,
      actorRole: head.designation,
      targetName: `${lead.name} (${lead.designation})`,
      summary: `Scoped department objective and instructed Team Lead.`,
      outputPreview: headPlan.departmentObjective,
      status: 'completed',
      durationMs: headRes.durationMs,
      retryCount: headRes.retryCount,
      communicationId: headCommId,
      executionId: headExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(head.id, `Awaiting department report from ${lead.name}`, 'active');
  }

  // Hop 3: Team Lead Task Assignment (Gemini) -> Inserts REAL DB Task
  await getActiveCompany(companyId);
  hop = 3;
  await setAgentWorking(lead.id, 'Selecting specialist and assigning department task', 'busy');
  let selectedEmployee = employeePool[0];
  let createdTask: typeof tasks.$inferSelect;
  let assignment: {
    selectedEmployeeName: string;
    taskTitle: string;
    taskDescription: string;
    dueDate: string;
    rationale: string;
  };
  try {
    const roster = employeePool
      .map((e) => `- ${e.name} | ${e.designation} | Skills: ${e.skills.join(', ')}`)
      .join('\n');

    const leadAssignRes = await generateStructuredJSON<typeof assignment>({
      systemInstruction: lead.systemPrompt,
      input: [
        `Objective from ${head.name}: ${headPlan.departmentObjective}`,
        `Instructions: ${headPlan.leadInstructions}`,
        `Available team members:\n${roster}`,
        'Choose the single best AI employee and create ONE clear, executable task with specific acceptance criteria.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          selectedEmployeeName: { type: 'string' },
          taskTitle: { type: 'string' },
          taskDescription: { type: 'string' },
          dueDate: { type: 'string', description: 'YYYY-MM-DD' },
          rationale: { type: 'string' },
        },
        required: ['selectedEmployeeName', 'taskTitle', 'taskDescription', 'dueDate', 'rationale'],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-lead-assignment',
    });

    assignment = leadAssignRes.data;
    selectedEmployee =
      employeePool.find(
        (e) =>
          e.name.toLowerCase() === assignment.selectedEmployeeName.toLowerCase() ||
          assignment.selectedEmployeeName.toLowerCase().includes(e.name.toLowerCase()),
      ) ?? employeePool[0];

    const [insertedTask] = await db
      .insert(tasks)
      .values({
        companyId,
        departmentId: targetDept.id,
        assigneeAgentId: selectedEmployee.id,
        reviewerAgentId: lead.id,
        title: assignment.taskTitle.slice(0, 180),
        description: assignment.taskDescription,
        status: 'assigned',
        priority: ceoDelegation.priority,
        dueDate: assignment.dueDate,
      })
      .returning();
    createdTask = insertedTask;
    broadcastCompanyEvent(companyId, 'task:created', { taskId: createdTask.id });

    const leadExecId = await logExec({
      companyId,
      agentId: lead.id,
      agentName: lead.name,
      workflowName: 'phase2_team_lead_assignment',
      status: 'completed',
      inputSummary: headPlan.departmentObjective,
      outputSummary: `Assigned "${createdTask.title}" to ${selectedEmployee.name}`,
      durationMs: leadAssignRes.durationMs,
      retryCount: leadAssignRes.retryCount,
    });

    const leadCommId = await logComm({
      companyId,
      senderAgentId: lead.id,
      senderName: `${lead.name} (${lead.designation})`,
      receiverAgentId: selectedEmployee.id,
      receiverDepartmentId: targetDept.id,
      receiverLabel: `${selectedEmployee.name} (${selectedEmployee.designation})`,
      messageType: 'task_assignment',
      relatedTaskId: createdTask.id,
      priority: ceoDelegation.priority,
      content: `Task assigned: "${createdTask.title}" — ${assignment.taskDescription} (Due ${assignment.dueDate}). Rationale: ${assignment.rationale}`,
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'team_lead_assignment',
      actorName: lead.name,
      actorRole: lead.designation,
      targetName: `${selectedEmployee.name} (${selectedEmployee.designation})`,
      summary: `Created task #${createdTask.id}: "${createdTask.title}".`,
      outputPreview: assignment.rationale,
      status: 'completed',
      durationMs: leadAssignRes.durationMs,
      retryCount: leadAssignRes.retryCount,
      communicationId: leadCommId,
      executionId: leadExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(lead.id, `Waiting on ${selectedEmployee.name}'s deliverable`, 'active');
  }

  // Hop 4: AI Employee Execution (Gemini)
  await getActiveCompany(companyId);
  hop = 4;
  const knowledge = await getScopedKnowledge(companyId, targetDept.slug);
  await db.update(tasks).set({ status: 'in_progress', updatedAt: new Date() }).where(eq(tasks.id, createdTask.id));
  await setAgentWorking(selectedEmployee.id, `Executing: ${createdTask.title}`, 'busy');

  let empOutput = '';
  let empSummary = '';
  try {
    const empRes = await generateStructuredJSON<{
      deliverable: string;
      summary: string;
      assumptions: string;
      openQuestions: string;
    }>({
      systemInstruction: selectedEmployee.systemPrompt,
      input: [
        `Task #${createdTask.id}: ${createdTask.title}`,
        `Instructions from ${lead.name}: ${createdTask.description}`,
        `Priority: ${createdTask.priority} | Due: ${createdTask.dueDate}`,
        knowledge ? `Company Knowledge Context:\n${knowledge}` : '',
        'Deliver concrete, high-signal output in Markdown. Clearly flag any simulated/estimated data and never claim unexecuted code has run.',
      ].filter(Boolean).join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          deliverable: { type: 'string' },
          summary: { type: 'string' },
          assumptions: { type: 'string' },
          openQuestions: { type: 'string' },
        },
        required: ['deliverable', 'summary', 'assumptions', 'openQuestions'],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-employee-execution',
    });

    empOutput = empRes.data.deliverable;
    empSummary = empRes.data.summary;

    await db
      .update(tasks)
      .set({
        status: 'under_review',
        resultOutput: empOutput,
        reviewNotes: `Submitted by ${selectedEmployee.name}: ${empSummary}`,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, createdTask.id));

    const empExecId = await logExec({
      companyId,
      agentId: selectedEmployee.id,
      agentName: selectedEmployee.name,
      workflowName: 'phase2_employee_execution',
      status: 'completed',
      inputSummary: createdTask.title,
      outputSummary: empSummary,
      durationMs: empRes.durationMs,
      retryCount: empRes.retryCount,
    });

    const empCommId = await logComm({
      companyId,
      senderAgentId: selectedEmployee.id,
      senderName: `${selectedEmployee.name} (${selectedEmployee.designation})`,
      receiverAgentId: lead.id,
      receiverDepartmentId: targetDept.id,
      receiverLabel: `${lead.name} (${lead.designation})`,
      messageType: 'task_completion',
      relatedTaskId: createdTask.id,
      priority: ceoDelegation.priority,
      content: `Submitted deliverable for "${createdTask.title}". Summary: ${empSummary}. Assumptions: ${empRes.data.assumptions}`,
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'employee_execution',
      actorName: selectedEmployee.name,
      actorRole: selectedEmployee.designation,
      targetName: `${lead.name} (${lead.designation})`,
      summary: `Submitted work output for review.`,
      outputPreview: empSummary,
      status: 'completed',
      durationMs: empRes.durationMs,
      retryCount: empRes.retryCount,
      communicationId: empCommId,
      executionId: empExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(selectedEmployee.id, 'Submitted task deliverable for review', 'active');
  }

  // Hop 5 (+ optional bounded revision Hop 6): Team Lead Review (Gemini)
  let revisionCount = 0;
  let finalVerdict: 'approved' | 'needs_revision' | 'rejected' = 'approved';
  let finalReviewSummary = '';
  let finalTaskStatus = 'completed';

  for (let round = 0; round <= PHASE2_LIMITS.maxRevisions; round++) {
    await getActiveCompany(companyId);
    hop += 1;
    await setAgentWorking(lead.id, `Reviewing ${selectedEmployee.name}'s output`, 'busy');
    let reviewData: {
      verdict: 'approved' | 'needs_revision' | 'rejected';
      qualitySummary: string;
      feedback: string;
    };
    try {
      const revRes = await generateStructuredJSON<typeof reviewData>({
        systemInstruction: lead.systemPrompt,
        input: [
          `Review Round ${round + 1} for Task #${createdTask.id}: ${createdTask.title}`,
          `Original Criteria: ${createdTask.description}`,
          `Submitted Deliverable by ${selectedEmployee.name}:\n${sanitizePromptInput(empOutput, 16000)}`,
          round === PHASE2_LIMITS.maxRevisions
            ? 'This is the final permitted review round; choose approved if acceptable or rejected if still flawed.'
            : 'Return verdict: approved, needs_revision, or rejected with concise constructive feedback.',
        ].join('\n\n'),
        schema: {
          type: 'object',
          properties: {
            verdict: { type: 'string', enum: ['approved', 'needs_revision', 'rejected'] },
            qualitySummary: { type: 'string' },
            feedback: { type: 'string' },
          },
          required: ['verdict', 'qualitySummary', 'feedback'],
        },
        thinkingLevel: 'low',
        timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
        label: `phase2-lead-review-${round + 1}`,
      });
      reviewData = revRes.data;
      finalVerdict = reviewData.verdict;
      finalReviewSummary = reviewData.qualitySummary;

      const revExecId = await logExec({
        companyId,
        agentId: lead.id,
        agentName: lead.name,
        workflowName: 'phase2_team_lead_review',
        status: 'completed',
        inputSummary: `Review "${createdTask.title}" (round ${round + 1})`,
        outputSummary: `${reviewData.verdict}: ${reviewData.qualitySummary}`,
        durationMs: revRes.durationMs,
        retryCount: revRes.retryCount,
      });

      const revCommId = await logComm({
        companyId,
        senderAgentId: lead.id,
        senderName: `${lead.name} (${lead.designation})`,
        receiverAgentId: reviewData.verdict === 'needs_revision' ? selectedEmployee.id : head.id,
        receiverDepartmentId: targetDept.id,
        receiverLabel:
          reviewData.verdict === 'needs_revision'
            ? `${selectedEmployee.name} (${selectedEmployee.designation})`
            : `${head.name} (${head.designation})`,
        messageType: 'progress_update',
        relatedTaskId: createdTask.id,
        priority: ceoDelegation.priority,
        content: `Team Lead Review [${reviewData.verdict}]: ${reviewData.qualitySummary} | Feedback: ${reviewData.feedback}`,
        responseStatus: reviewData.verdict === 'approved' ? 'resolved' : 'acknowledged',
        hopCount: hop,
      });

      emitStep({
        hop,
        stage: 'team_lead_review',
        actorName: lead.name,
        actorRole: lead.designation,
        targetName: reviewData.verdict === 'needs_revision' ? selectedEmployee.name : head.name,
        summary: `Reviewed task output — verdict: ${reviewData.verdict}.`,
        outputPreview: reviewData.qualitySummary,
        status: 'completed',
        durationMs: revRes.durationMs,
        retryCount: revRes.retryCount,
        communicationId: revCommId,
        executionId: revExecId,
        verdict: reviewData.verdict,
        isRealGemini: true,
      });
    } finally {
      await setAgentWorking(lead.id, 'Available', 'active');
    }

    if (reviewData.verdict === 'needs_revision' && round < PHASE2_LIMITS.maxRevisions) {
      revisionCount += 1;
      hop += 1;
      await getActiveCompany(companyId);
      await setAgentWorking(selectedEmployee.id, `Revising: ${createdTask.title}`, 'busy');
      try {
        const fixRes = await generateStructuredJSON<{ deliverable: string; summary: string }>({
          systemInstruction: selectedEmployee.systemPrompt,
          input: [
            `Revise Task #${createdTask.id}: ${createdTask.title}`,
            `Team Lead Feedback: ${reviewData.feedback}`,
            `Previous Draft:\n${sanitizePromptInput(empOutput, 16000)}`,
          ].join('\n\n'),
          schema: {
            type: 'object',
            properties: {
              deliverable: { type: 'string' },
              summary: { type: 'string' },
            },
            required: ['deliverable', 'summary'],
          },
          thinkingLevel: 'low',
          timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
          label: 'phase2-employee-revision',
        });
        empOutput = fixRes.data.deliverable;
        empSummary = fixRes.data.summary;

        await db
          .update(tasks)
          .set({ status: 'under_review', resultOutput: empOutput, updatedAt: new Date() })
          .where(eq(tasks.id, createdTask.id));

        const fixExecId = await logExec({
          companyId,
          agentId: selectedEmployee.id,
          agentName: selectedEmployee.name,
          workflowName: 'phase2_employee_revision',
          status: 'completed',
          inputSummary: `Revision for "${createdTask.title}"`,
          outputSummary: empSummary,
          durationMs: fixRes.durationMs,
          retryCount: fixRes.retryCount,
        });

        emitStep({
          hop,
          stage: 'employee_revision',
          actorName: selectedEmployee.name,
          actorRole: selectedEmployee.designation,
          targetName: lead.name,
          summary: `Submitted bounded revision #${revisionCount}.`,
          outputPreview: empSummary,
          status: 'completed',
          durationMs: fixRes.durationMs,
          retryCount: fixRes.retryCount,
          executionId: fixExecId,
          isRealGemini: true,
        });
      } finally {
        await setAgentWorking(selectedEmployee.id, 'Available', 'active');
      }
      continue;
    }

    finalTaskStatus = reviewData.verdict === 'approved' ? 'completed' : 'rejected';
    await db
      .update(tasks)
      .set({
        status: finalTaskStatus,
        reviewNotes: `Team Lead (${lead.name}) verdict: ${reviewData.verdict.toUpperCase()}\n${reviewData.qualitySummary}\n${reviewData.feedback}`,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, createdTask.id));
    broadcastCompanyEvent(companyId, 'task:updated', { taskId: createdTask.id, status: finalTaskStatus });
    break;
  }

  // Hop +1: Department Report by Department Head (Gemini)
  await getActiveCompany(companyId);
  hop += 1;
  await setAgentWorking(head.id, `Compiling department report for ${ceo.name}`, 'busy');
  let reportRow: typeof companyReports.$inferSelect;
  try {
    const repRes = await generateStructuredJSON<{
      title: string;
      summary: string;
      content: string;
      recommendations: string[];
    }>({
      systemInstruction: head.systemPrompt,
      input: [
        `Prepare a formal Department Report for CEO ${ceo.name} summarizing execution of the Founder directive.`,
        `Department: ${targetDept.name}`,
        `Task Completed: #${createdTask.id} "${createdTask.title}" (Assignee: ${selectedEmployee.name}, Review Verdict: ${finalVerdict})`,
        `Team Lead Review: ${finalReviewSummary}`,
        `Deliverable Summary:\n${empSummary}\n${empOutput.slice(0, 6000)}`,
        'Distinguish actual completed workflow outputs from recommendations or simulated estimates.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
          content: { type: 'string' },
          recommendations: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'summary', 'content', 'recommendations'],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-department-report',
    });

    const [insertedReport] = await db
      .insert(companyReports)
      .values({
        companyId,
        departmentId: targetDept.id,
        reportType: 'department',
        title: repRes.data.title,
        summary: repRes.data.summary,
        content: repRes.data.content,
        recommendations: repRes.data.recommendations,
        generatedByName: `${head.name} (${head.designation})`,
        isAiGenerated: true,
      })
      .returning();
    reportRow = insertedReport;

    await db.insert(knowledgeDocs).values({
      companyId,
      departmentId: targetDept.id,
      docType: 'report',
      title: repRes.data.title,
      content: `${repRes.data.summary}\n\n${repRes.data.content}`,
      allowedDepartments: ['all'],
      authorName: `${head.name} (${head.designation})`,
    });

    const repExecId = await logExec({
      companyId,
      agentId: head.id,
      agentName: head.name,
      workflowName: 'phase2_department_report',
      status: 'completed',
      inputSummary: `Report on "${createdTask.title}"`,
      outputSummary: repRes.data.title,
      durationMs: repRes.durationMs,
      retryCount: repRes.retryCount,
    });

    const repCommId = await logComm({
      companyId,
      senderAgentId: head.id,
      senderName: `${head.name} (${head.designation})`,
      receiverAgentId: ceo.id,
      receiverDepartmentId: targetDept.id,
      receiverLabel: `${ceo.name} (CEO)`,
      messageType: 'progress_update',
      relatedTaskId: createdTask.id,
      priority: ceoDelegation.priority,
      content: `Department Report submitted: "${repRes.data.title}". Summary: ${repRes.data.summary}`,
      responseStatus: 'sent',
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'department_report',
      actorName: head.name,
      actorRole: head.designation,
      targetName: `${ceo.name} (CEO)`,
      summary: `Submitted Department Report #${reportRow.id}: "${reportRow.title}".`,
      outputPreview: reportRow.summary,
      status: 'completed',
      durationMs: repRes.durationMs,
      retryCount: repRes.retryCount,
      communicationId: repCommId,
      executionId: repExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(head.id, 'Available', 'active');
  }

  // Final Hop: CEO Synthesis & Optional Approval Gate (Gemini)
  await getActiveCompany(companyId);
  hop += 1;
  await setAgentWorking(ceo.id, 'Synthesizing department report for Founder', 'busy');
  let approvalId: number | null = null;
  try {
    const synthRes = await generateStructuredJSON<{
      executiveSummary: string;
      announcementTitle: string;
      createFounderApproval: boolean;
      approvalTitle: string;
      approvalCategory: 'budget' | 'strategy' | 'hiring' | 'sales_outreach' | 'architecture' | 'policy';
      approvalDescription: string;
    }>({
      systemInstruction: ceo.systemPrompt,
      input: [
        `Original Founder Directive: ${cleanDirective}`,
        `Department Report from ${head.name} (${targetDept.name}): "${reportRow.title}"`,
        `Summary: ${reportRow.summary}`,
        `Recommendations: ${reportRow.recommendations.join('; ')}`,
        `Task Review Verdict: ${finalVerdict}`,
        'Provide a crisp CEO synthesis for the Founder. Create an approval item if any recommended next step involves spend, external outreach, hiring, or strategic commitment.',
      ].join('\n\n'),
      schema: {
        type: 'object',
        properties: {
          executiveSummary: { type: 'string' },
          announcementTitle: { type: 'string' },
          createFounderApproval: { type: 'boolean' },
          approvalTitle: { type: 'string' },
          approvalCategory: {
            type: 'string',
            enum: ['budget', 'strategy', 'hiring', 'sales_outreach', 'architecture', 'policy'],
          },
          approvalDescription: { type: 'string' },
        },
        required: [
          'executiveSummary',
          'announcementTitle',
          'createFounderApproval',
          'approvalTitle',
          'approvalCategory',
          'approvalDescription',
        ],
      },
      thinkingLevel: 'low',
      timeoutMs: PHASE2_LIMITS.maxAgentTimeoutMs,
      label: 'phase2-ceo-synthesis',
    });

    if (synthRes.data.createFounderApproval || ceoDelegation.requiresFounderApproval) {
      const [appRow] = await db
        .insert(approvals)
        .values({
          companyId,
          requestedByAgentId: ceo.id,
          requestedByName: `${ceo.name} (CEO)`,
          category: synthRes.data.approvalCategory,
          title: synthRes.data.approvalTitle || `Approve follow-up: ${reportRow.title}`,
          description: synthRes.data.approvalDescription || ceoDelegation.approvalReason,
          estimatedAmount: '0.00',
          status: 'pending',
        })
        .returning();
      approvalId = appRow.id;
      broadcastCompanyEvent(companyId, 'approval:updated', { approvalId, status: 'pending' });
    }

    const existingAnnouncements = Array.isArray(company.ceoAnnouncements) ? company.ceoAnnouncements : [];
    await db
      .update(companies)
      .set({
        ceoAnnouncements: [
          {
            id: `chain-${Date.now()}`,
            title: synthRes.data.announcementTitle,
            message: synthRes.data.executiveSummary,
            date: new Date().toISOString().slice(0, 10),
          },
          ...existingAnnouncements,
        ].slice(0, 10),
        updatedAt: new Date(),
      })
      .where(eq(companies.id, companyId));

    const synthExecId = await logExec({
      companyId,
      agentId: ceo.id,
      agentName: ceo.name,
      workflowName: 'phase2_ceo_synthesis',
      status: 'completed',
      inputSummary: reportRow.title,
      outputSummary: synthRes.data.executiveSummary,
      durationMs: synthRes.durationMs,
      retryCount: synthRes.retryCount,
    });

    const synthCommId = await logComm({
      companyId,
      senderAgentId: ceo.id,
      senderName: `${ceo.name} (CEO)`,
      receiverLabel: 'Founder',
      messageType: approvalId ? 'approval_request' : 'progress_update',
      relatedTaskId: createdTask.id,
      priority: ceoDelegation.priority,
      content: synthRes.data.executiveSummary,
      responseStatus: 'sent',
      hopCount: hop,
    });

    emitStep({
      hop,
      stage: 'ceo_synthesis',
      actorName: ceo.name,
      actorRole: ceo.designation,
      targetName: 'Human Founder',
      summary: approvalId
        ? `Synthesized report and queued Founder approval #${approvalId}.`
        : 'Synthesized executive outcome and notified Founder.',
      outputPreview: synthRes.data.executiveSummary,
      status: 'completed',
      durationMs: synthRes.durationMs,
      retryCount: synthRes.retryCount,
      communicationId: synthCommId,
      executionId: synthExecId,
      isRealGemini: true,
    });
  } finally {
    await setAgentWorking(ceo.id, 'Available', 'active');
  }

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: `${ceo.name} (CEO)`,
    action: 'phase2_chain_completed',
    entityType: 'company',
    entityId: companyId,
    details: `Completed full chain Founder→CEO→${head.name}→${lead.name}→${selectedEmployee.name}→Review(${finalVerdict})→Report(#${reportRow.id})→CEO in ${Date.now() - startedAt}ms.`,
  });

  broadcastCompanyEvent(companyId, 'company:updated', { companyId });

  return {
    companyId,
    directive: cleanDirective,
    status: 'completed',
    department: { id: targetDept.id, name: targetDept.name, code: targetDept.code },
    participants: {
      ceo: `${ceo.name} (${ceo.designation})`,
      head: `${head.name} (${head.designation})`,
      lead: `${lead.name} (${lead.designation})`,
      employee: `${selectedEmployee.name} (${selectedEmployee.designation})`,
    },
    taskId: createdTask.id,
    taskStatus: finalTaskStatus,
    reviewVerdict: finalVerdict,
    revisionCount,
    reportId: reportRow.id,
    approvalId,
    totalDurationMs: Date.now() - startedAt,
    steps,
  };
}
