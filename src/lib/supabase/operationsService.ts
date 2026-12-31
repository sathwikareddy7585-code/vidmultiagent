import { ensureAnonymousSession, formatSupabaseError, getSupabaseClient } from '../supabase.ts';
import {
  clampStr,
  clampStringArray,
  LIMITS,
  makeDocId,
  sanitizeCode,
  sanitizeId,
  sha256Hex,
} from './constants.ts';
import {
  mapAgent,
  mapApproval,
  mapArtifact,
  mapAuditLog,
  mapCompanyMemory,
  mapDecision,
  mapDepartment,
  mapExecutionLog,
  mapMeeting,
  mapMessage,
  mapNotification,
  mapProject,
  mapReport,
  mapTask,
  mapTestResult,
  mapUsageRecord,
  mapWorkflow,
  mapWorkflowStep,
} from './mappers.ts';
import type {
  SbAgent,
  SbApproval,
  SbArtifact,
  SbAuditLog,
  SbCompanyMemory,
  SbDecision,
  SbDepartment,
  SbExecutionLog,
  SbMeeting,
  SbMessage,
  SbNotification,
  SbProject,
  SbReport,
  SbTask,
  SbTestResult,
  SbUsageRecord,
  SbWorkflow,
  SbWorkflowStep,
} from './types.ts';

async function requireUid(): Promise<string> {
  const session = await ensureAnonymousSession();
  return session.user.id;
}

/**
 * Generic Supabase Realtime subscription for any company-scoped table.
 */
export function subscribeCompanyTable(
  companyId: string,
  table: string,
  onEvent: () => void,
): () => void {
  const client = getSupabaseClient();
  const channelName = `${table}_${companyId}_${Math.random().toString(36).slice(2, 8)}`;
  const channel = client
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table, filter: `company_id=eq.${companyId}` },
      onEvent,
    )
    .subscribe();
  return () => {
    void client.removeChannel(channel);
  };
}

// ------------------------------------------------------------------------------
// Departments & Agents
// ------------------------------------------------------------------------------
export async function listDepartments(companyId: string, maxItems = 50): Promise<SbDepartment[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('departments')
    .select('*')
    .eq('company_id', companyId)
    .order('name', { ascending: true })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'departments.list');
  return (data ?? []).map(mapDepartment);
}

export async function listAgents(companyId: string, maxItems = 120): Promise<SbAgent[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('agents')
    .select('*')
    .eq('company_id', companyId)
    .order('employee_code', { ascending: true })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'agents.list');
  return (data ?? []).map(mapAgent);
}

export async function updateAgentStatus(
  companyId: string,
  agentId: string,
  status: SbAgent['status'],
  currentTaskSummary?: string,
): Promise<void> {
  const client = getSupabaseClient();
  const patch: Record<string, unknown> = { status };
  if (currentTaskSummary !== undefined) {
    patch.current_task_summary = clampStr(currentTaskSummary, LIMITS.AGENT_SUMMARY_MAX);
  }
  const { error } = await client
    .from('agents')
    .update(patch)
    .eq('company_id', companyId)
    .eq('id', agentId);
  if (error) formatSupabaseError(error, 'agents.updateStatus');
}

export async function createDynamicAgent(
  companyId: string,
  input: {
    departmentId: string;
    managerAgentId?: string;
    name: string;
    designation: string;
    responsibilities: string;
    skills: string[];
    systemPrompt: string;
  },
): Promise<SbAgent> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = makeDocId('emp');
  const employeeCode = sanitizeCode(`DYN_${Date.now().toString(36).slice(-5).toUpperCase()}`);
  const { data, error } = await client
    .from('agents')
    .insert({
      id,
      company_id: companyId,
      owner_id: ownerId,
      department_id: input.departmentId,
      employee_code: employeeCode,
      name: clampStr(input.name, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(input.designation, LIMITS.DISPLAY_NAME_MAX),
      tier: 'employee',
      manager_agent_id: input.managerAgentId || null,
      responsibilities: clampStr(input.responsibilities, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(input.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      system_prompt: clampStr(input.systemPrompt, LIMITS.AGENT_PROMPT_MAX),
      status: 'active',
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'agents.createDynamic');
  return mapAgent(data);
}

// ------------------------------------------------------------------------------
// Projects & Tasks
// ------------------------------------------------------------------------------
export async function listProjects(companyId: string, maxItems = 50): Promise<SbProject[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('projects')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'projects.list');
  return (data ?? []).map(mapProject);
}

export async function createProject(
  companyId: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    departmentId?: string;
    techStack?: string;
    priority?: SbProject['priority'];
    status?: SbProject['status'];
  },
): Promise<SbProject> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = input.id ? sanitizeId(input.id, 'prj') : makeDocId('prj');
  const { data, error } = await client
    .from('projects')
    .upsert(
      {
        id,
        company_id: companyId,
        owner_id: ownerId,
        department_id: input.departmentId || null,
        name: clampStr(input.name, LIMITS.PROJECT_NAME_MAX),
        description: clampStr(input.description, LIMITS.PROJECT_DESC_MAX),
        tech_stack: clampStr(input.techStack || 'React + TypeScript + Supabase', LIMITS.TECH_STACK_MAX),
        status: input.status || 'planned',
        priority: input.priority || 'medium',
        progress: 0,
        current_stage: 'initialized',
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'projects.create');
  return mapProject(data);
}

export async function listTasks(companyId: string, maxItems = 100): Promise<SbTask[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('tasks')
    .select('*')
    .eq('company_id', companyId)
    .order('updated_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'tasks.list');
  return (data ?? []).map(mapTask);
}

export async function createTask(
  companyId: string,
  projectId: string,
  input: {
    id?: string;
    title: string;
    description?: string;
    departmentId?: string;
    assigneeAgentId?: string;
    priority?: SbTask['priority'];
    dependsOnTaskIds?: string[];
  },
): Promise<SbTask> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = input.id ? sanitizeId(input.id, 'tsk') : makeDocId('tsk');
  const { data, error } = await client
    .from('tasks')
    .insert({
      id,
      company_id: companyId,
      project_id: projectId,
      owner_id: ownerId,
      department_id: input.departmentId || null,
      assignee_agent_id: input.assigneeAgentId || null,
      title: clampStr(input.title, LIMITS.TASK_TITLE_MAX),
      description: clampStr(input.description, LIMITS.TASK_DESC_MAX),
      status: input.assigneeAgentId ? 'assigned' : 'pending',
      priority: input.priority || 'medium',
      depends_on_task_ids: clampStringArray(input.dependsOnTaskIds, LIMITS.TASK_DEPS_MAX, LIMITS.ID_MAX),
      attempt_count: 0,
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'tasks.create');
  return mapTask(data);
}

export async function upsertIdempotentTask(
  companyId: string,
  projectId: string,
  taskId: string,
  input: {
    title: string;
    description?: string;
    departmentId?: string;
    assigneeAgentId?: string;
    status: SbTask['status'];
    priority?: SbTask['priority'];
    resultOutput?: string;
    reviewNotes?: string;
    attemptCount: number;
  },
): Promise<SbTask> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const safeId = sanitizeId(taskId, 'tsk');
  const { data, error } = await client
    .from('tasks')
    .upsert(
      {
        id: safeId,
        company_id: companyId,
        project_id: projectId,
        owner_id: ownerId,
        department_id: input.departmentId || null,
        assignee_agent_id: input.assigneeAgentId || null,
        title: clampStr(input.title, LIMITS.TASK_TITLE_MAX),
        description: clampStr(input.description, LIMITS.TASK_DESC_MAX),
        status: input.status,
        priority: input.priority || 'high',
        result_output: input.resultOutput !== undefined ? clampStr(input.resultOutput, LIMITS.TASK_OUTPUT_MAX) : '',
        review_notes: input.reviewNotes !== undefined ? clampStr(input.reviewNotes, LIMITS.TASK_REVIEW_MAX) : '',
        attempt_count: Math.min(Math.max(Math.round(input.attemptCount), 0), 50),
        idempotency_key: safeId,
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'tasks.upsertIdempotent');
  return mapTask(data);
}

export async function claimTaskAtomic(
  companyId: string,
  taskId: string,
  assigneeAgentId?: string,
): Promise<boolean> {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc('claim_task_atomic', {
    p_company_id: companyId,
    p_task_id: taskId,
    p_assignee_agent_id: assigneeAgentId ?? null,
  });
  if (error) formatSupabaseError(error, 'tasks.claimAtomic');
  return Boolean(data);
}

// ------------------------------------------------------------------------------
// Workflows & Checkpointed Steps
// ------------------------------------------------------------------------------
export async function createIdempotentWorkflow(
  companyId: string,
  projectId: string,
  input: {
    id: string;
    name: string;
    mode?: 'phase4' | 'chain_of_command';
    maxRetries?: number;
    currentStage?: string;
    checkpoint?: string;
  },
): Promise<SbWorkflow> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = sanitizeId(input.id, 'wf');
  let checkpointJson: Record<string, unknown> = {};
  if (input.checkpoint) {
    try {
      checkpointJson = JSON.parse(input.checkpoint) as Record<string, unknown>;
    } catch {
      checkpointJson = { raw: input.checkpoint.slice(0, LIMITS.CHECKPOINT_MAX) };
    }
  }
  const { data, error } = await client
    .from('workflow_executions')
    .upsert(
      {
        id,
        company_id: companyId,
        project_id: projectId,
        owner_id: ownerId,
        name: clampStr(input.name, LIMITS.WORKFLOW_NAME_MAX),
        mode: input.mode || 'chain_of_command',
        status: 'running',
        current_stage: clampStr(input.currentStage || 'initialized', LIMITS.STAGE_MAX),
        checkpoint: checkpointJson,
        max_retries: Math.min(Math.max(input.maxRetries ?? 2, 0), 50),
        lease_holder: ownerId,
        lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
        idempotency_key: id,
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'workflows.createIdempotent');
  return mapWorkflow(data);
}

export async function updateWorkflowCheckpoint(
  companyId: string,
  projectId: string,
  workflowId: string,
  patch: {
    status?: SbWorkflow['status'];
    currentStage?: string;
    checkpoint?: string;
    retryCount?: number;
    errorMessage?: string;
  },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const update: Record<string, unknown> = {};
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.currentStage !== undefined) update.current_stage = clampStr(patch.currentStage, LIMITS.STAGE_MAX);
  if (patch.checkpoint !== undefined) {
    try {
      update.checkpoint = JSON.parse(patch.checkpoint);
    } catch {
      update.checkpoint = { raw: patch.checkpoint.slice(0, LIMITS.CHECKPOINT_MAX) };
    }
  }
  if (patch.retryCount !== undefined) update.retry_count = Math.min(Math.max(Math.round(patch.retryCount), 0), 50);
  if (patch.errorMessage !== undefined) update.error_message = clampStr(patch.errorMessage, LIMITS.ERROR_MSG_MAX);
  if (patch.status === 'running') {
    update.lease_holder = ownerId;
    update.lease_expires_at = new Date(Date.now() + 120_000).toISOString();
  } else if (patch.status) {
    update.lease_expires_at = null;
  }
  const { error } = await client
    .from('workflow_executions')
    .update(update)
    .eq('company_id', companyId)
    .eq('project_id', projectId)
    .eq('id', workflowId);
  if (error) formatSupabaseError(error, 'workflows.updateCheckpoint');
}

export async function upsertWorkflowStep(
  companyId: string,
  projectId: string,
  workflowId: string,
  input: {
    stepKey: string;
    stepOrder?: number;
    assignedAgent?: string;
    status: SbWorkflowStep['status'];
    attemptCount: number;
    checkpoint?: string;
    outputJson?: Record<string, unknown>;
    errorMessage?: string;
    durationMs?: number;
  },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const safeWfId = sanitizeId(workflowId, 'wf');
  const stepKey = clampStr(input.stepKey, 80);
  const id = sanitizeId(`${safeWfId}_${stepKey}`, 'stp');
  const { error } = await client.from('workflow_steps').upsert(
    {
      id,
      company_id: companyId,
      project_id: projectId,
      workflow_id: safeWfId,
      owner_id: ownerId,
      step_key: stepKey,
      step_order: input.stepOrder ?? 0,
      assigned_agent: clampStr(input.assignedAgent, LIMITS.DISPLAY_NAME_MAX),
      status: input.status,
      attempt_count: Math.min(Math.max(Math.round(input.attemptCount), 0), 20),
      checkpoint: input.checkpoint ? clampStr(input.checkpoint, LIMITS.CHECKPOINT_MAX) : '',
      output_json: input.outputJson ?? null,
      error_message: input.errorMessage ? clampStr(input.errorMessage, LIMITS.ERROR_MSG_MAX) : '',
      duration_ms: input.durationMs ?? null,
      lease_holder: input.status === 'running' ? ownerId : null,
      lease_expires_at: input.status === 'running' ? new Date(Date.now() + 90_000).toISOString() : null,
    },
    { onConflict: 'workflow_id,step_key' },
  );
  if (error) formatSupabaseError(error, 'workflow_steps.upsert');
}

export async function listWorkflowsForProject(
  companyId: string,
  projectId: string,
  maxItems = 15,
): Promise<SbWorkflow[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('workflow_executions')
    .select('*')
    .eq('company_id', companyId)
    .eq('project_id', projectId)
    .order('updated_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'workflows.list');
  return (data ?? []).map(mapWorkflow);
}

export async function listWorkflowSteps(
  companyId: string,
  projectId: string,
  workflowId: string,
  maxItems = 30,
): Promise<SbWorkflowStep[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('workflow_steps')
    .select('*')
    .eq('company_id', companyId)
    .eq('project_id', projectId)
    .eq('workflow_id', workflowId)
    .order('step_order', { ascending: true })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'workflow_steps.list');
  return (data ?? []).map(mapWorkflowStep);
}

// ------------------------------------------------------------------------------
// Artifacts, Execution Logs & Test Results
// ------------------------------------------------------------------------------
export async function listArtifacts(companyId: string, maxItems = 60): Promise<SbArtifact[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('artifacts')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'artifacts.list');
  return (data ?? []).map(mapArtifact);
}

export async function saveArtifact(
  companyId: string,
  projectId: string,
  input: {
    id?: string;
    title: string;
    artifactType: SbArtifact['artifactType'];
    path?: string;
    content?: string;
    createdByName?: string;
    version?: number;
  },
): Promise<SbArtifact> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = input.id ? sanitizeId(input.id, 'art') : makeDocId('art');
  const fullContent = input.content || '';
  const sha = fullContent ? await sha256Hex(fullContent) : '';
  const { data, error } = await client
    .from('artifacts')
    .upsert(
      {
        id,
        company_id: companyId,
        project_id: projectId,
        owner_id: ownerId,
        title: clampStr(input.title, LIMITS.ARTIFACT_TITLE_MAX),
        artifact_type: input.artifactType,
        path: clampStr(input.path, LIMITS.ARTIFACT_PATH_MAX),
        content_preview: fullContent.slice(0, LIMITS.ARTIFACT_PREVIEW_MAX),
        sha256: sha,
        size_bytes: new TextEncoder().encode(fullContent).length,
        version: input.version ?? 1,
        created_by_name: clampStr(input.createdByName, LIMITS.DISPLAY_NAME_MAX),
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'artifacts.save');
  return mapArtifact(data);
}

export async function appendExecutionLog(
  companyId: string,
  projectId: string,
  input: { stage?: string; actorName?: string; level: SbExecutionLog['level']; message: string; durationMs?: number },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { error } = await client.from('execution_logs').insert({
    id: makeDocId('log'),
    company_id: companyId,
    project_id: projectId,
    owner_id: ownerId,
    stage: clampStr(input.stage, LIMITS.STAGE_MAX),
    actor_name: clampStr(input.actorName, LIMITS.DISPLAY_NAME_MAX),
    level: input.level,
    message: clampStr(input.message, LIMITS.LOG_MSG_MAX),
    duration_ms: input.durationMs ?? null,
  });
  if (error) formatSupabaseError(error, 'execution_logs.insert');
}

export async function appendTestResult(
  companyId: string,
  projectId: string,
  input: {
    suiteName: string;
    runType: SbTestResult['runType'];
    status: SbTestResult['status'];
    passedCount: number;
    failedCount: number;
    output?: string;
  },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { error } = await client.from('test_results').insert({
    id: makeDocId('tst'),
    company_id: companyId,
    project_id: projectId,
    owner_id: ownerId,
    suite_name: clampStr(input.suiteName, LIMITS.TEST_SUITE_MAX),
    run_type: input.runType,
    status: input.status,
    passed_count: Math.max(0, Math.round(input.passedCount)),
    failed_count: Math.max(0, Math.round(input.failedCount)),
    output: clampStr(input.output, LIMITS.TEST_OUTPUT_MAX),
  });
  if (error) formatSupabaseError(error, 'test_results.insert');
}

export async function listExecutionLogs(companyId: string, maxItems = 50): Promise<SbExecutionLog[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('execution_logs')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'execution_logs.list');
  return (data ?? []).map(mapExecutionLog);
}

export async function listTestResults(companyId: string, maxItems = 30): Promise<SbTestResult[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('test_results')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'test_results.list');
  return (data ?? []).map(mapTestResult);
}

// ------------------------------------------------------------------------------
// Messages, Meetings, Decisions, Approvals, Memory & Reports
// ------------------------------------------------------------------------------
export async function listMessages(companyId: string, maxItems = 60): Promise<SbMessage[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('messages')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'messages.list');
  return (data ?? []).map(mapMessage);
}

export async function sendMessage(
  companyId: string,
  input: {
    channel?: string;
    senderName: string;
    receiverLabel: string;
    messageType: SbMessage['messageType'];
    priority: SbMessage['priority'];
    content: string;
    relatedMeetingId?: string;
  },
): Promise<SbMessage> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { data, error } = await client
    .from('messages')
    .insert({
      id: makeDocId('msg'),
      company_id: companyId,
      owner_id: ownerId,
      channel: clampStr(input.channel || 'executive', LIMITS.MSG_CHANNEL_MAX),
      sender_name: clampStr(input.senderName, LIMITS.DISPLAY_NAME_MAX),
      receiver_label: clampStr(input.receiverLabel, LIMITS.DISPLAY_NAME_MAX),
      message_type: input.messageType,
      priority: input.priority,
      content: clampStr(input.content, LIMITS.MSG_CONTENT_MAX),
      related_meeting_id: input.relatedMeetingId || null,
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'messages.insert');
  return mapMessage(data);
}

export async function listMeetings(companyId: string, maxItems = 30): Promise<SbMeeting[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('meetings')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'meetings.list');
  return (data ?? []).map(mapMeeting);
}

export async function createMeeting(
  companyId: string,
  input: {
    title: string;
    meetingType: SbMeeting['meetingType'];
    topic?: string;
    agenda?: string[];
    summary?: string;
    status?: SbMeeting['status'];
  },
): Promise<SbMeeting> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { data, error } = await client
    .from('meetings')
    .insert({
      id: makeDocId('mtg'),
      company_id: companyId,
      owner_id: ownerId,
      title: clampStr(input.title, LIMITS.MEETING_TITLE_MAX),
      meeting_type: input.meetingType,
      topic: clampStr(input.topic, LIMITS.MEETING_TOPIC_MAX),
      agenda: clampStringArray(input.agenda, LIMITS.MEETING_AGENDA_MAX, LIMITS.MEETING_AGENDA_ITEM_MAX),
      summary: clampStr(input.summary, LIMITS.MEETING_SUMMARY_MAX),
      status: input.status || 'scheduled',
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'meetings.insert');
  return mapMeeting(data);
}

export async function recordDecision(
  companyId: string,
  input: {
    title: string;
    rationale?: string;
    decidedByName: string;
    category?: string;
    impact: SbDecision['impact'];
  },
): Promise<SbDecision> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { data, error } = await client
    .from('decisions')
    .insert({
      id: makeDocId('dec'),
      company_id: companyId,
      owner_id: ownerId,
      title: clampStr(input.title, LIMITS.DECISION_TITLE_MAX),
      rationale: clampStr(input.rationale, LIMITS.DECISION_RATIONALE_MAX),
      decided_by_name: clampStr(input.decidedByName, LIMITS.DISPLAY_NAME_MAX),
      decided_by_uid: ownerId,
      category: clampStr(input.category || 'execution', 80),
      impact: input.impact,
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'decisions.insert');
  return mapDecision(data);
}

export async function listApprovals(companyId: string, maxItems = 50): Promise<SbApproval[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('approvals')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'approvals.list');
  return (data ?? []).map(mapApproval);
}

export async function requestApproval(
  companyId: string,
  input: {
    requestedByType: 'agent' | 'member';
    requestedByName: string;
    category: string;
    title: string;
    description?: string;
    estimatedAmount?: number;
  },
): Promise<SbApproval> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { data, error } = await client
    .from('approvals')
    .insert({
      id: makeDocId('apr'),
      company_id: companyId,
      owner_id: ownerId,
      requested_by_type: input.requestedByType,
      requested_by_uid: ownerId,
      requested_by_name: clampStr(input.requestedByName, LIMITS.DISPLAY_NAME_MAX),
      category: clampStr(input.category, 80),
      title: clampStr(input.title, LIMITS.APPROVAL_TITLE_MAX),
      description: clampStr(input.description, LIMITS.APPROVAL_DESC_MAX),
      estimated_amount: input.estimatedAmount ?? null,
      status: 'pending',
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'approvals.insert');
  return mapApproval(data);
}

export async function decideApprovalTransaction(
  companyId: string,
  approvalId: string,
  status: 'approved' | 'rejected',
  notes?: string,
): Promise<SbApproval> {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc('decide_approval_atomic', {
    p_company_id: companyId,
    p_approval_id: approvalId,
    p_status: status,
    p_notes: clampStr(notes, LIMITS.APPROVAL_NOTES_MAX),
  });
  if (error) formatSupabaseError(error, 'approvals.decide');
  return mapApproval(data);
}

export async function listCompanyMemory(companyId: string, maxItems = 40): Promise<SbCompanyMemory[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('company_memory')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'company_memory.list');
  return (data ?? []).map(mapCompanyMemory);
}

export async function saveCompanyMemory(
  companyId: string,
  input: {
    memoryType: SbCompanyMemory['memoryType'];
    title: string;
    content: string;
    tags?: string[];
    authorName?: string;
  },
): Promise<SbCompanyMemory> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { data, error } = await client
    .from('company_memory')
    .insert({
      id: makeDocId('mem'),
      company_id: companyId,
      owner_id: ownerId,
      memory_type: input.memoryType,
      title: clampStr(input.title, LIMITS.MEMORY_TITLE_MAX),
      content: clampStr(input.content, LIMITS.MEMORY_CONTENT_MAX),
      tags: clampStringArray(input.tags, LIMITS.MEMORY_TAGS_MAX, LIMITS.MEMORY_TAG_LEN_MAX),
      author_name: clampStr(input.authorName, LIMITS.DISPLAY_NAME_MAX),
    })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'company_memory.insert');
  return mapCompanyMemory(data);
}

export async function saveReport(
  companyId: string,
  input: {
    id?: string;
    departmentId?: string;
    projectId?: string;
    reportType: SbReport['reportType'];
    title: string;
    summary?: string;
    contentMarkdown: string;
    authorName: string;
  },
): Promise<SbReport> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const id = input.id ? sanitizeId(input.id, 'rpt') : makeDocId('rpt');
  const { data, error } = await client
    .from('reports')
    .upsert(
      {
        id,
        company_id: companyId,
        owner_id: ownerId,
        department_id: input.departmentId || null,
        project_id: input.projectId || null,
        report_type: input.reportType,
        title: clampStr(input.title, LIMITS.DECISION_TITLE_MAX),
        summary: clampStr(input.summary, 2000),
        content_markdown: input.contentMarkdown.slice(0, LIMITS.ARTIFACT_PREVIEW_MAX),
        author_name: clampStr(input.authorName, LIMITS.DISPLAY_NAME_MAX),
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'reports.save');
  return mapReport(data);
}

export async function listReports(companyId: string, maxItems = 30): Promise<SbReport[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('reports')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'reports.list');
  return (data ?? []).map(mapReport);
}

// ------------------------------------------------------------------------------
// Notifications, Usage & Activity Logs
// ------------------------------------------------------------------------------
export async function listNotifications(companyId: string, maxItems = 30): Promise<SbNotification[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('notifications')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'notifications.list');
  return (data ?? []).map(mapNotification);
}

export async function markNotificationRead(companyId: string, notificationId: string): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('notifications')
    .update({ read: true })
    .eq('company_id', companyId)
    .eq('id', notificationId);
  if (error) formatSupabaseError(error, 'notifications.markRead');
}

export async function recordUsage(
  companyId: string,
  input: {
    category: SbUsageRecord['category'];
    model?: string;
    operation: string;
    inputChars?: number;
    outputChars?: number;
    status: SbUsageRecord['status'];
  },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { error } = await client.from('usage_records').insert({
    id: makeDocId('use'),
    company_id: companyId,
    owner_id: ownerId,
    category: input.category,
    model: input.model || '',
    operation: clampStr(input.operation, 120),
    input_chars: Math.max(0, Math.round(input.inputChars ?? 0)),
    output_chars: Math.max(0, Math.round(input.outputChars ?? 0)),
    status: input.status,
  });
  if (error) {
    console.warn('[supabase:usage_records]', error.message);
  }
}

export async function listAuditLogs(companyId: string, maxItems = 50): Promise<SbAuditLog[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('activity_logs')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'activity_logs.list');
  return (data ?? []).map(mapAuditLog);
}

export async function appendAuditLog(
  companyId: string,
  input: {
    actorName: string;
    actorType: SbAuditLog['actorType'];
    action: string;
    entityType: string;
    entityId?: string;
    details?: string;
    level: SbAuditLog['level'];
  },
): Promise<void> {
  const client = getSupabaseClient();
  const ownerId = await requireUid();
  const { error } = await client.from('activity_logs').insert({
    id: makeDocId('aud'),
    company_id: companyId,
    owner_id: ownerId,
    actor_uid: ownerId,
    actor_name: clampStr(input.actorName, LIMITS.DISPLAY_NAME_MAX),
    actor_type: input.actorType,
    action: clampStr(input.action, LIMITS.AUDIT_ACTION_MAX),
    entity_type: clampStr(input.entityType, 80),
    entity_id: input.entityId || '',
    details: clampStr(input.details, LIMITS.AUDIT_DETAILS_MAX),
    level: input.level,
  });
  if (error) {
    console.warn('[supabase:activity_logs]', error.message);
  }
}
