import { desc, eq, and } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agentExecutions,
  agents,
  approvals,
  artifacts,
  communications,
  companies,
  companyReports,
  departments,
  knowledgeDocs,
  marketingCampaigns,
  meetingMessages,
  meetings,
  salesLeads,
  supportTickets,
  tasks,
} from '../db/schema.ts';
import { generateStructuredJSON, sanitizePromptInput } from './gemini.ts';
import { recordActivity } from './dbHelpers.ts';
import { broadcastCompanyEvent } from './ws.ts';

const MAX_AGENT_HOP_COUNT = 4;

async function retrieveScopedKnowledge(companyId: number, departmentSlug?: string) {
  const docs = await db
    .select()
    .from(knowledgeDocs)
    .where(eq(knowledgeDocs.companyId, companyId))
    .orderBy(desc(knowledgeDocs.createdAt))
    .limit(12);

  const filtered = docs.filter((doc) => {
    const allowed = doc.allowedDepartments ?? ['all'];
    if (allowed.includes('all')) return true;
    if (!departmentSlug) return false;
    return allowed.includes(departmentSlug);
  });

  return filtered
    .slice(0, 6)
    .map((d) => `[${d.docType.toUpperCase()}] ${d.title}: ${d.content.slice(0, 500)}`)
    .join('\n\n');
}

async function logExecution(params: {
  companyId: number;
  agentId?: number | null;
  agentName: string;
  workflowName: string;
  status: 'completed' | 'failed' | 'timeout';
  inputSummary: string;
  outputSummary?: string;
  durationMs: number;
  retryCount: number;
  errorMessage?: string;
}) {
  await db.insert(agentExecutions).values({
    companyId: params.companyId,
    agentId: params.agentId ?? null,
    agentName: params.agentName,
    workflowName: params.workflowName,
    status: params.status,
    inputSummary: params.inputSummary.slice(0, 400),
    outputSummary: (params.outputSummary ?? '').slice(0, 600),
    durationMs: params.durationMs,
    retryCount: params.retryCount,
    errorMessage: params.errorMessage ?? null,
  });
}

async function assertCompanyActive(companyId: number) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error('Company not found.');
  if (company.workflowStatus === 'paused') {
    throw new Error('Company workflows are currently paused by the Founder. Resume workflows to run AI agents.');
  }
  return company;
}

/**
 * 1. CEO Strategic Bootstrap Workflow
 * Translates Founder vision into strategic plan, KPIs, executive announcements,
 * risk alerts, and industry-specific recommended departments.
 */
export async function runCeoStrategicPlan(companyId: number) {
  const company = await assertCompanyActive(companyId);
  const deptList = await db.select().from(departments).where(eq(departments.companyId, companyId));
  const knowledge = await retrieveScopedKnowledge(companyId);

  const [ceo] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.companyId, companyId), eq(agents.tier, 'ceo')))
    .limit(1);

  const systemInstruction = ceo?.systemPrompt ??
    `You are the CEO of ${company.name} (${company.industry}). Formulate a crisp, delegation-first strategic plan.`;

  const input = [
    `Company Name: ${sanitizePromptInput(company.name)}`,
    `Industry: ${sanitizePromptInput(company.industry)}`,
    `Description: ${sanitizePromptInput(company.description)}`,
    `Initial Idea: ${sanitizePromptInput(company.initialIdea)}`,
    `Objectives: ${sanitizePromptInput(company.objectives)}`,
    `Goals: ${sanitizePromptInput(company.goals)}`,
    `Target Customers: ${sanitizePromptInput(company.targetCustomers)}`,
    `Existing Departments: ${deptList.map((d) => d.name).join(', ')}`,
    knowledge ? `Company Knowledge:\n${knowledge}` : '',
    'Produce a comprehensive strategic plan delegating ownership to the C-suite and departments, identify top risks, suggest up to 2 industry-specific additional departments not already in the list, and write 1 executive announcement and 1 approval proposal requiring Founder sign-off.',
  ].filter(Boolean).join('\n\n');

  const schema = {
    type: 'object',
    properties: {
      strategicPlan: { type: 'string', description: 'Markdown formatted executive strategic plan with 90-day milestones and KPIs.' },
      announcementTitle: { type: 'string' },
      announcementMessage: { type: 'string' },
      departmentObjectives: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            departmentName: { type: 'string' },
            objective: { type: 'string' },
            kpiTarget: { type: 'string' },
          },
          required: ['departmentName', 'objective', 'kpiTarget'],
        },
      },
      recommendedDepartments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            code: { type: 'string' },
            description: { type: 'string' },
            rationale: { type: 'string' },
          },
          required: ['name', 'code', 'description', 'rationale'],
        },
      },
      approvalRequest: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          category: { type: 'string' },
        },
        required: ['title', 'description', 'category'],
      },
    },
    required: ['strategicPlan', 'announcementTitle', 'announcementMessage', 'departmentObjectives', 'recommendedDepartments', 'approvalRequest'],
  };

  try {
    const res = await generateStructuredJSON<{
      strategicPlan: string;
      announcementTitle: string;
      announcementMessage: string;
      departmentObjectives: Array<{ departmentName: string; objective: string; kpiTarget: string }>;
      recommendedDepartments: Array<{ name: string; code: string; description: string; rationale: string }>;
      approvalRequest: { title: string; description: string; category: string };
    }>({
      systemInstruction,
      input,
      schema,
      thinkingLevel: 'medium',
      label: 'ceo-strategic-plan',
    });

    const existingAnnouncements = Array.isArray(company.ceoAnnouncements) ? company.ceoAnnouncements : [];
    const nextAnnouncements = [
      {
        id: `ceo-${Date.now()}`,
        title: res.data.announcementTitle,
        message: res.data.announcementMessage,
        date: new Date().toISOString().slice(0, 10),
      },
      ...existingAnnouncements,
    ].slice(0, 8);

    await db
      .update(companies)
      .set({
        ceoStrategicPlan: res.data.strategicPlan,
        ceoAnnouncements: nextAnnouncements,
        ceoActivatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(companies.id, companyId));

    // Apply KPI targets to matching departments
    for (const item of res.data.departmentObjectives) {
      const target = deptList.find((d) =>
        d.name.toLowerCase().includes(item.departmentName.toLowerCase()) ||
        item.departmentName.toLowerCase().includes(d.name.toLowerCase()),
      );
      if (target) {
        await db
          .update(departments)
          .set({ objectives: item.objective, kpiSummary: item.kpiTarget })
          .where(eq(departments.id, target.id));
      }
    }

    // Add CEO-recommended departments (if not already present)
    for (const rec of res.data.recommendedDepartments.slice(0, 2)) {
      const slug = rec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const exists = deptList.some((d) => d.slug === slug || d.name.toLowerCase() === rec.name.toLowerCase());
      if (!exists && slug) {
        await db.insert(departments).values({
          companyId,
          name: rec.name,
          slug,
          code: rec.code.slice(0, 5).toUpperCase(),
          description: rec.description,
          objectives: rec.rationale,
          budgetAllocated: '25000.00',
          isRecommended: true,
          kpiSummary: 'CEO-recommended department awaiting staffing',
        });
      }
    }

    // Log CEO approval request for the Founder
    await db.insert(approvals).values({
      companyId,
      requestedByAgentId: ceo?.id ?? null,
      requestedByName: `${ceo?.name ?? 'Elena Vance'} (CEO)`,
      category: ['budget', 'strategy', 'hiring', 'sales_outreach', 'architecture', 'policy'].includes(res.data.approvalRequest.category)
        ? res.data.approvalRequest.category
        : 'strategy',
      title: res.data.approvalRequest.title,
      description: res.data.approvalRequest.description,
      estimatedAmount: '0.00',
      status: 'pending',
    });

    await db.insert(knowledgeDocs).values({
      companyId,
      docType: 'decision',
      title: `CEO Strategic Plan — ${new Date().toISOString().slice(0, 10)}`,
      content: res.data.strategicPlan,
      allowedDepartments: ['all'],
      authorName: `${ceo?.name ?? 'Elena Vance'} (CEO)`,
    });

    await logExecution({
      companyId,
      agentId: ceo?.id ?? null,
      agentName: ceo?.name ?? 'CEO Agent',
      workflowName: 'ceo_strategic_bootstrap',
      status: 'completed',
      inputSummary: `Strategic planning for ${company.name}`,
      outputSummary: res.data.announcementTitle,
      durationMs: res.durationMs,
      retryCount: res.retryCount,
    });

    await recordActivity({
      companyId,
      actorType: 'agent',
      actorName: `${ceo?.name ?? 'Elena Vance'} (CEO)`,
      action: 'strategic_plan_generated',
      entityType: 'company',
      entityId: companyId,
      details: `Generated strategic plan, updated department KPIs, and recommended ${res.data.recommendedDepartments.length} new department(s).`,
    });

    broadcastCompanyEvent(companyId, 'company:updated', { companyId });
    return res.data;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'CEO workflow failed';
    await logExecution({
      companyId,
      agentId: ceo?.id ?? null,
      agentName: ceo?.name ?? 'CEO Agent',
      workflowName: 'ceo_strategic_bootstrap',
      status: 'failed',
      inputSummary: `Strategic planning for ${company.name}`,
      durationMs: 0,
      retryCount: 0,
      errorMessage: msg,
    });
    throw error;
  }
}

/**
 * 2. Execute Assigned Task + Team Lead Review
 */
export async function executeAgentTask(companyId: number, taskId: number) {
  const company = await assertCompanyActive(companyId);
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.companyId, companyId)))
    .limit(1);
  if (!task) throw new Error('Task not found.');

  const assignee = task.assigneeAgentId
    ? (await db.select().from(agents).where(eq(agents.id, task.assigneeAgentId)).limit(1))[0]
    : (await db.select().from(agents).where(and(eq(agents.companyId, companyId), eq(agents.tier, 'ceo'))).limit(1))[0];

  const dept = task.departmentId
    ? (await db.select().from(departments).where(eq(departments.id, task.departmentId)).limit(1))[0]
    : undefined;

  const reviewer = task.reviewerAgentId
    ? (await db.select().from(agents).where(eq(agents.id, task.reviewerAgentId)).limit(1))[0]
    : undefined;

  const knowledge = await retrieveScopedKnowledge(companyId, dept?.slug);

  await db
    .update(tasks)
    .set({ status: 'in_progress', updatedAt: new Date() })
    .where(eq(tasks.id, taskId));
  broadcastCompanyEvent(companyId, 'task:updated', { taskId, status: 'in_progress' });

  const schema = {
    type: 'object',
    properties: {
      deliverable: { type: 'string', description: 'Complete actionable work output formatted cleanly in Markdown.' },
      summary: { type: 'string' },
      blockers: { type: 'string' },
      recommendedNextStep: { type: 'string' },
    },
    required: ['deliverable', 'summary', 'blockers', 'recommendedNextStep'],
  };

  try {
    const res = await generateStructuredJSON<{
      deliverable: string;
      summary: string;
      blockers: string;
      recommendedNextStep: string;
    }>({
      systemInstruction: assignee?.systemPrompt ?? `You are an AI specialist at ${company.name}.`,
      input: [
        `Task: ${sanitizePromptInput(task.title)}`,
        `Instructions: ${sanitizePromptInput(task.description)}`,
        `Priority: ${task.priority}`,
        knowledge ? `Approved Company Context:\n${knowledge}` : '',
        'Deliver high-quality structured work. Do not claim unexecuted code has run or passed live tests.',
      ].filter(Boolean).join('\n\n'),
      schema,
      thinkingLevel: 'low',
      label: `task-${taskId}`,
    });

    await db
      .update(tasks)
      .set({
        status: 'under_review',
        resultOutput: res.data.deliverable,
        reviewNotes: `Submitted by ${assignee?.name ?? 'AI Agent'}: ${res.data.summary}`,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));

    // Structured handoff message to Team Lead
    await db.insert(communications).values({
      companyId,
      senderAgentId: assignee?.id ?? null,
      senderName: `${assignee?.name ?? 'AI Agent'} (${assignee?.designation ?? 'Specialist'})`,
      receiverAgentId: reviewer?.id ?? null,
      receiverDepartmentId: dept?.id ?? null,
      receiverLabel: reviewer ? `${reviewer.name} (${reviewer.designation})` : (dept?.name ?? 'Management'),
      messageType: 'task_completion',
      relatedProjectId: task.projectId,
      relatedTaskId: task.id,
      priority: task.priority,
      content: `Task "${task.title}" submitted for review. Summary: ${res.data.summary}. Next step: ${res.data.recommendedNextStep}`,
      responseStatus: 'sent',
      hopCount: 1,
    });

    await logExecution({
      companyId,
      agentId: assignee?.id ?? null,
      agentName: assignee?.name ?? 'AI Agent',
      workflowName: 'execute_task',
      status: 'completed',
      inputSummary: task.title,
      outputSummary: res.data.summary,
      durationMs: res.durationMs,
      retryCount: res.retryCount,
    });

    await recordActivity({
      companyId,
      actorType: 'agent',
      actorName: assignee?.name ?? 'AI Agent',
      action: 'task_executed',
      entityType: 'task',
      entityId: taskId,
      details: `Completed draft output for "${task.title}" and escalated for review.`,
    });

    broadcastCompanyEvent(companyId, 'task:updated', { taskId, status: 'under_review' });
    return res.data;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Task execution failed';
    await db.update(tasks).set({ status: 'blocked', reviewNotes: msg, updatedAt: new Date() }).where(eq(tasks.id, taskId));
    await logExecution({
      companyId,
      agentId: assignee?.id ?? null,
      agentName: assignee?.name ?? 'AI Agent',
      workflowName: 'execute_task',
      status: 'failed',
      inputSummary: task.title,
      durationMs: 0,
      retryCount: 0,
      errorMessage: msg,
    });
    throw error;
  }
}

/**
 * 3. End-to-End Product Development Pipeline
 * Sequential graph: PM → Architect → Developer → QA → Security Audit
 * Persists real artifacts with `isExecuted: false`.
 */
export async function runProductPipeline(companyId: number, featureBrief: string, projectId?: number | null) {
  const company = await assertCompanyActive(companyId);
  const allDepts = await db.select().from(departments).where(eq(departments.companyId, companyId));
  const engDept = allDepts.find((d) => d.slug === 'software-development');
  const qaDept = allDepts.find((d) => d.slug === 'quality-assurance');
  const cleanBrief = sanitizePromptInput(featureBrief, 2500);

  const stageSpecs: Array<{
    type: 'requirements' | 'architecture' | 'code' | 'test_report' | 'security_audit';
    title: string;
    role: string;
    agentName: string;
    deptId: number | null;
    language: string;
    instruction: string;
  }> = [
    {
      type: 'requirements',
      title: `PRD: ${cleanBrief.slice(0, 60)}`,
      role: 'Product Manager Agent',
      agentName: 'Maya Patel (PM)',
      deptId: engDept?.id ?? null,
      language: 'markdown',
      instruction: 'Draft crisp product requirements, user stories, acceptance criteria, and non-goals.',
    },
    {
      type: 'architecture',
      title: `Architecture & Schema: ${cleanBrief.slice(0, 50)}`,
      role: 'System Architect Agent',
      agentName: 'Sora Takahashi (Architect)',
      deptId: engDept?.id ?? null,
      language: 'markdown',
      instruction: 'Define system architecture, normalized database schema, REST API contracts, and integration boundaries based on the PRD.',
    },
    {
      type: 'code',
      title: `Core Implementation Blueprint: ${cleanBrief.slice(0, 48)}`,
      role: 'Backend Developer Agent',
      agentName: 'Lucas Meyer (Backend)',
      deptId: engDept?.id ?? null,
      language: 'typescript',
      instruction: 'Draft clean TypeScript service/controller code with Zod validation and parameterized queries. Clearly note this is generated artifact code, not yet executed.',
    },
    {
      type: 'test_report',
      title: `QA Test Matrix: ${cleanBrief.slice(0, 52)}`,
      role: 'Automation Testing Agent',
      agentName: 'Ethan Brooks (QA)',
      deptId: qaDept?.id ?? null,
      language: 'markdown',
      instruction: 'Write test cases, edge cases, and manual review notes for the drafted code. Explicitly mark all tests as NOT YET EXECUTED.',
    },
    {
      type: 'security_audit',
      title: `Security Review: ${cleanBrief.slice(0, 52)}`,
      role: 'Security Testing Agent',
      agentName: 'Isabella Rossi (Security)',
      deptId: qaDept?.id ?? null,
      language: 'markdown',
      instruction: 'Audit the architecture and code draft for authentication, authorization, input validation, injection, and secret-handling risks. List actionable mitigations.',
    },
  ];

  const createdArtifacts: Array<typeof artifacts.$inferSelect> = [];
  let rollingContext = `Company: ${company.name} (${company.industry})\nFeature Brief: ${cleanBrief}`;

  for (const stage of stageSpecs) {
    const schema = {
      type: 'object',
      properties: {
        content: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['content', 'summary'],
    };

    const res = await generateStructuredJSON<{ content: string; summary: string }>({
      systemInstruction: `You are the ${stage.role} at ${company.name}. Produce structured engineering artifacts. Never claim code has been executed or live tests passed.`,
      input: `${stage.instruction}\n\nPrevious pipeline context:\n${rollingContext.slice(0, 4500)}`,
      schema,
      thinkingLevel: 'low',
      label: `product-pipeline-${stage.type}`,
    });

    const [art] = await db
      .insert(artifacts)
      .values({
        companyId,
        projectId: projectId ?? null,
        departmentId: stage.deptId,
        createdByName: stage.agentName,
        artifactType: stage.type,
        title: stage.title,
        content: res.data.content,
        language: stage.language,
        reviewStatus: stage.type === 'security_audit' ? 'reviewed' : 'draft',
        isExecuted: false,
      })
      .returning();

    createdArtifacts.push(art);
    rollingContext += `\n\n--- ${stage.type.toUpperCase()} SUMMARY ---\n${res.data.summary}\n${res.data.content.slice(0, 800)}`;

    await logExecution({
      companyId,
      agentName: stage.agentName,
      workflowName: `product_pipeline:${stage.type}`,
      status: 'completed',
      inputSummary: cleanBrief,
      outputSummary: res.data.summary,
      durationMs: res.durationMs,
      retryCount: res.retryCount,
    });
  }

  await db.insert(communications).values({
    companyId,
    senderName: 'Isabella Rossi (Security)',
    receiverLabel: 'Dr. Vikram Rao (CTO)',
    messageType: 'progress_update',
    relatedProjectId: projectId ?? null,
    priority: 'high',
    content: `Product development pipeline completed 5 artifacts for "${cleanBrief.slice(0, 80)}". Note: Code and QA test plans are persisted for review and have not been executed in a live runtime.`,
    responseStatus: 'sent',
    hopCount: Math.min(stageSpecs.length, MAX_AGENT_HOP_COUNT),
  });

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: 'Product Development Pipeline',
    action: 'pipeline_completed',
    entityType: 'artifact',
    details: `Generated PRD, architecture, code draft, QA test plan, and security audit for "${cleanBrief.slice(0, 60)}".`,
  });

  broadcastCompanyEvent(companyId, 'artifacts:updated', { count: createdArtifacts.length });
  return createdArtifacts;
}

/**
 * 4. Multi-Agent Meeting Round
 * Runs real Gemini turns for invited agents grounded in prior messages.
 */
export async function runMeetingRound(companyId: number, meetingId: number, founderPrompt?: string) {
  const company = await assertCompanyActive(companyId);
  const [meeting] = await db
    .select()
    .from(meetings)
    .where(and(eq(meetings.id, meetingId), eq(meetings.companyId, companyId)))
    .limit(1);
  if (!meeting) throw new Error('Meeting not found.');

  if (meeting.status === 'scheduled') {
    await db.update(meetings).set({ status: 'active', updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  }

  if (founderPrompt && founderPrompt.trim()) {
    await db.insert(meetingMessages).values({
      meetingId,
      senderType: 'founder',
      senderAgentId: null,
      senderName: 'Founder',
      senderRole: 'Human Founder',
      stance: 'decision',
      content: sanitizePromptInput(founderPrompt, 2000),
    });
    broadcastCompanyEvent(companyId, 'meeting:message', { meetingId });
  }

  const companyAgents = await db.select().from(agents).where(eq(agents.companyId, companyId));
  const participantIds = (meeting.participantAgentIds ?? []).slice(0, 4);
  const speakers = companyAgents.filter((a) => participantIds.includes(a.id) && a.status !== 'inactive');
  const activeSpeakers = speakers.length > 0 ? speakers : companyAgents.filter((a) => a.tier === 'ceo' || a.tier === 'executive').slice(0, 3);

  const history = await db
    .select()
    .from(meetingMessages)
    .where(eq(meetingMessages.meetingId, meetingId))
    .orderBy(meetingMessages.createdAt);

  const transcriptLines = history.slice(-12).map((m) => `${m.senderName} (${m.senderRole}, ${m.stance}): ${m.content}`);
  const createdMessages: Array<typeof meetingMessages.$inferSelect> = [];

  for (const agent of activeSpeakers) {
    const schema = {
      type: 'object',
      properties: {
        stance: {
          type: 'string',
          enum: ['proposal', 'agree', 'disagree', 'concern', 'decision', 'question'],
        },
        message: {
          type: 'string',
          description: 'Concise 2-4 sentence executive contribution reacting to prior speakers and proposing concrete actions.',
        },
      },
      required: ['stance', 'message'],
    };

    const res = await generateStructuredJSON<{
      stance: 'proposal' | 'agree' | 'disagree' | 'concern' | 'decision' | 'question';
      message: string;
    }>({
      systemInstruction: agent.systemPrompt,
      input: [
        `Meeting: ${meeting.title} (${meeting.meetingType})`,
        `Topic: ${meeting.topic}`,
        `Agenda: ${(meeting.agenda ?? []).join('; ')}`,
        `Recent transcript:\n${transcriptLines.join('\n') || 'Meeting just opened. Give your opening perspective.'}`,
        'Speak authentically from your role. You may agree, disagree, raise a realistic trade-off, or propose a concrete owner/deadline.',
      ].join('\n\n'),
      schema,
      thinkingLevel: 'low',
      label: `meeting-${meetingId}-${agent.employeeCode}`,
    });

    const [saved] = await db
      .insert(meetingMessages)
      .values({
        meetingId,
        senderType: 'agent',
        senderAgentId: agent.id,
        senderName: agent.name,
        senderRole: agent.designation,
        stance: res.data.stance,
        content: res.data.message,
      })
      .returning();

    createdMessages.push(saved);
    transcriptLines.push(`${agent.name} (${agent.designation}, ${res.data.stance}): ${res.data.message}`);
    broadcastCompanyEvent(companyId, 'meeting:message', { meetingId, message: saved });

    await logExecution({
      companyId,
      agentId: agent.id,
      agentName: agent.name,
      workflowName: 'meeting_turn',
      status: 'completed',
      inputSummary: meeting.title,
      outputSummary: res.data.message,
      durationMs: res.durationMs,
      retryCount: res.retryCount,
    });
  }

  return createdMessages;
}

/**
 * 5. Summarize Meeting & Persist Minutes into Company Knowledge Base
 */
export async function summarizeMeeting(companyId: number, meetingId: number) {
  const company = await assertCompanyActive(companyId);
  const [meeting] = await db
    .select()
    .from(meetings)
    .where(and(eq(meetings.id, meetingId), eq(meetings.companyId, companyId)))
    .limit(1);
  if (!meeting) throw new Error('Meeting not found.');

  const msgs = await db
    .select()
    .from(meetingMessages)
    .where(eq(meetingMessages.meetingId, meetingId))
    .orderBy(meetingMessages.createdAt);

  if (msgs.length === 0) {
    throw new Error('Cannot summarize an empty meeting. Run a discussion round first.');
  }

  const transcript = msgs.map((m) => `${m.senderName} (${m.senderRole}, ${m.stance}): ${m.content}`).join('\n');

  const schema = {
    type: 'object',
    properties: {
      summary: { type: 'string' },
      minutes: { type: 'string' },
      actionItems: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            item: { type: 'string' },
            owner: { type: 'string' },
            dueDate: { type: 'string' },
            status: { type: 'string' },
          },
          required: ['item', 'owner', 'dueDate', 'status'],
        },
      },
    },
    required: ['summary', 'minutes', 'actionItems'],
  };

  const res = await generateStructuredJSON<{
    summary: string;
    minutes: string;
    actionItems: Array<{ item: string; owner: string; dueDate: string; status: string }>;
  }>({
    systemInstruction: `You are the executive secretary summarizing a formal meeting at ${company.name}.`,
    input: `Meeting: ${meeting.title}\nTopic: ${meeting.topic}\n\nTranscript:\n${transcript}`,
    schema,
    thinkingLevel: 'low',
    label: `meeting-summary-${meetingId}`,
  });

  const [updated] = await db
    .update(meetings)
    .set({
      status: 'completed',
      summary: res.data.summary,
      minutes: res.data.minutes,
      actionItems: res.data.actionItems,
      updatedAt: new Date(),
    })
    .where(eq(meetings.id, meetingId))
    .returning();

  await db.insert(knowledgeDocs).values({
    companyId,
    departmentId: meeting.departmentId,
    docType: 'minutes',
    title: `Minutes: ${meeting.title}`,
    content: `${res.data.summary}\n\n${res.data.minutes}`,
    allowedDepartments: ['all'],
    authorName: 'CEO Meeting Coordinator',
  });

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: 'Executive Meeting Coordinator',
    action: 'meeting_summarized',
    entityType: 'meeting',
    entityId: meetingId,
    details: `Finalized minutes and ${res.data.actionItems.length} action item(s) for "${meeting.title}".`,
  });

  broadcastCompanyEvent(companyId, 'meeting:updated', { meetingId, status: 'completed' });
  return updated;
}

/**
 * 6. Generate Sales Lead Analysis & Personalized Outreach Draft
 * (NEVER sends real external emails without founder approval!)
 */
export async function generateLeadOutreach(companyId: number, leadId: number) {
  const company = await assertCompanyActive(companyId);
  const [lead] = await db
    .select()
    .from(salesLeads)
    .where(and(eq(salesLeads.id, leadId), eq(salesLeads.companyId, companyId)))
    .limit(1);
  if (!lead) throw new Error('Sales lead not found.');

  const schema = {
    type: 'object',
    properties: {
      leadScore: { type: 'integer' },
      outreachDraft: { type: 'string' },
      analysisNote: { type: 'string' },
    },
    required: ['leadScore', 'outreachDraft', 'analysisNote'],
  };

  const res = await generateStructuredJSON<{
    leadScore: number;
    outreachDraft: string;
    analysisNote: string;
  }>({
    systemInstruction: `You are the Sales Outreach & Analysis Agent at ${company.name} (${company.industry}). Draft personalized outreach for HUMAN FOUNDER APPROVAL. Never send emails externally.`,
    input: [
      `Lead: ${lead.contactName} at ${lead.organization} (${lead.industry})`,
      `Stage: ${lead.stage} | Estimated Deal Value: $${lead.estimatedValue}`,
      `Company Offering: ${company.initialIdea}`,
      `Notes: ${lead.notes ?? ''}`,
    ].join('\n'),
    schema,
    thinkingLevel: 'low',
    label: `sales-lead-${leadId}`,
  });

  const clampedScore = Math.max(0, Math.min(100, Math.round(res.data.leadScore)));
  const [updated] = await db
    .update(salesLeads)
    .set({
      leadScore: clampedScore,
      outreachDraft: res.data.outreachDraft,
      notes: res.data.analysisNote,
      updatedAt: new Date(),
    })
    .where(eq(salesLeads.id, leadId))
    .returning();

  await db.insert(approvals).values({
    companyId,
    requestedByName: 'Sales Outreach Agent',
    category: 'sales_outreach',
    title: `Approve Outreach Draft: ${lead.organization}`,
    description: `Draft message prepared for ${lead.contactName}. No email has been sent.`,
    estimatedAmount: String(lead.estimatedValue ?? '0'),
    status: 'pending',
  });

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: 'Sales Outreach Agent',
    action: 'outreach_drafted',
    entityType: 'sales_lead',
    entityId: leadId,
    details: `Drafted outreach message for ${lead.organization} (Score: ${clampedScore}). Pending Founder approval.`,
  });

  return updated;
}

/**
 * 7. Generate Marketing Campaign Content & SEO Strategy
 */
export async function generateMarketingCampaignDraft(companyId: number, campaignId: number) {
  const company = await assertCompanyActive(companyId);
  const [campaign] = await db
    .select()
    .from(marketingCampaigns)
    .where(and(eq(marketingCampaigns.id, campaignId), eq(marketingCampaigns.companyId, companyId)))
    .limit(1);
  if (!campaign) throw new Error('Campaign not found.');

  const schema = {
    type: 'object',
    properties: {
      contentDraft: { type: 'string' },
      seoKeywords: { type: 'array', items: { type: 'string' } },
      performanceNotes: { type: 'string' },
    },
    required: ['contentDraft', 'seoKeywords', 'performanceNotes'],
  };

  const res = await generateStructuredJSON<{
    contentDraft: string;
    seoKeywords: string[];
    performanceNotes: string;
  }>({
    systemInstruction: `You are the CMO & Content team at ${company.name}. Produce sharp B2B launch copy, SEO terms, and channel recommendations.`,
    input: [
      `Campaign: ${campaign.name}`,
      `Channel: ${campaign.channel}`,
      `Audience: ${campaign.targetAudience}`,
      `Objective: ${campaign.objective}`,
      `Product Idea: ${company.initialIdea}`,
    ].join('\n'),
    schema,
    thinkingLevel: 'low',
    label: `marketing-${campaignId}`,
  });

  const [updated] = await db
    .update(marketingCampaigns)
    .set({
      contentDraft: res.data.contentDraft,
      seoKeywords: res.data.seoKeywords,
      performanceNotes: res.data.performanceNotes,
    })
    .where(eq(marketingCampaigns.id, campaignId))
    .returning();

  return updated;
}

/**
 * 8. Generate Customer Support Draft Response grounded in Knowledge Base
 */
export async function generateSupportResponse(companyId: number, ticketId: number) {
  const company = await assertCompanyActive(companyId);
  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.id, ticketId), eq(supportTickets.companyId, companyId)))
    .limit(1);
  if (!ticket) throw new Error('Support ticket not found.');

  const knowledge = await retrieveScopedKnowledge(companyId, 'customer-support');

  const schema = {
    type: 'object',
    properties: {
      category: { type: 'string' },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
      responseDraft: { type: 'string' },
      shouldEscalate: { type: 'boolean' },
    },
    required: ['category', 'priority', 'responseDraft', 'shouldEscalate'],
  };

  const res = await generateStructuredJSON<{
    category: string;
    priority: 'low' | 'medium' | 'high' | 'critical';
    responseDraft: string;
    shouldEscalate: boolean;
  }>({
    systemInstruction: `You are the Customer Support Agent at ${company.name}. Respond strictly using approved company policies and knowledge. Draft responses for human review.`,
    input: [
      `Customer: ${ticket.customerName}`,
      `Subject: ${ticket.subject}`,
      `Message: ${ticket.description}`,
      `Approved Company Knowledge:\n${knowledge || 'Standard governance policy applies.'}`,
    ].join('\n\n'),
    schema,
    thinkingLevel: 'low',
    label: `support-${ticketId}`,
  });

  const [updated] = await db
    .update(supportTickets)
    .set({
      category: res.data.category,
      priority: res.data.priority,
      status: res.data.shouldEscalate ? 'escalated' : 'in_progress',
      aiDraftResponse: res.data.responseDraft,
      updatedAt: new Date(),
    })
    .where(eq(supportTickets.id, ticketId))
    .returning();

  return updated;
}

/**
 * 9. Generate Company / Executive Report
 */
export async function generateCompanyReport(
  companyId: number,
  reportType: 'daily' | 'weekly' | 'monthly' | 'department' | 'project' | 'sales' | 'financial' | 'risk',
  departmentId?: number | null,
) {
  const company = await assertCompanyActive(companyId);
  const [depts, agts, tsks, leads, apps] = await Promise.all([
    db.select().from(departments).where(eq(departments.companyId, companyId)),
    db.select().from(agents).where(eq(agents.companyId, companyId)),
    db.select().from(tasks).where(eq(tasks.companyId, companyId)),
    db.select().from(salesLeads).where(eq(salesLeads.companyId, companyId)),
    db.select().from(approvals).where(eq(approvals.companyId, companyId)),
  ]);

  const targetDept = departmentId ? depts.find((d) => d.id === departmentId) : undefined;
  const completedTasks = tsks.filter((t) => t.status === 'completed').length;
  const pendingTasks = tsks.filter((t) => t.status !== 'completed' && t.status !== 'rejected').length;
  const pipelineVal = leads.reduce((sum, l) => sum + Number(l.estimatedValue ?? 0), 0);
  const pendingApprovals = apps.filter((a) => a.status === 'pending').length;

  const schema = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      summary: { type: 'string' },
      content: { type: 'string', description: 'Clean Markdown report clearly labeling estimated/demo metrics and AI-generated recommendations.' },
      recommendations: { type: 'array', items: { type: 'string' } },
    },
    required: ['title', 'summary', 'content', 'recommendations'],
  };

  const res = await generateStructuredJSON<{
    title: string;
    summary: string;
    content: string;
    recommendations: string[];
  }>({
    systemInstruction: `You are the CEO of ${company.name} authoring a formal ${reportType} report for the human Founder. Clearly distinguish stored operational data from AI recommendations and simulated/demo metrics.`,
    input: [
      `Report Type: ${reportType}${targetDept ? ` (${targetDept.name})` : ''}`,
      `Company: ${company.name} (${company.industry})`,
      `Actual Stored Counts: ${depts.length} departments, ${agts.length} AI agents, ${completedTasks} completed tasks, ${pendingTasks} open/pending tasks, ${pendingApprovals} pending founder approvals.`,
      `Sales CRM Pipeline (Demo/Stored): ${leads.length} leads totaling $${pipelineVal.toLocaleString()}.`,
      `Goals: ${company.goals}`,
    ].join('\n'),
    schema,
    thinkingLevel: 'low',
    label: `report-${reportType}`,
  });

  const [report] = await db
    .insert(companyReports)
    .values({
      companyId,
      departmentId: departmentId ?? null,
      reportType,
      title: res.data.title,
      summary: res.data.summary,
      content: res.data.content,
      recommendations: res.data.recommendations,
      generatedByName: 'Elena Vance (CEO)',
      isAiGenerated: true,
    })
    .returning();

  await recordActivity({
    companyId,
    actorType: 'agent',
    actorName: 'Elena Vance (CEO)',
    action: 'report_generated',
    entityType: 'report',
    entityId: report.id,
    details: `Generated ${reportType} executive report: "${report.title}".`,
  });

  return report;
}
