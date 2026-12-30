import { z } from 'zod';
import crypto from 'crypto';

/**
 * Phase 4 Task Lifecycle State Machine
 * PENDING -> READY -> QUEUED -> RUNNING -> REVIEW -> VERIFIED -> COMPLETED
 * Alternative states: BLOCKED, FAILED, RETRYING, AWAITING_APPROVAL, CANCELLED
 */
export type Phase4TaskState =
  | 'PENDING'
  | 'READY'
  | 'QUEUED'
  | 'RUNNING'
  | 'REVIEW'
  | 'VERIFIED'
  | 'COMPLETED'
  | 'BLOCKED'
  | 'FAILED'
  | 'RETRYING'
  | 'AWAITING_APPROVAL'
  | 'CANCELLED';

export const ALLOWED_TASK_TRANSITIONS: Record<Phase4TaskState, Phase4TaskState[]> = {
  PENDING: ['READY', 'BLOCKED', 'CANCELLED'],
  READY: ['QUEUED', 'RUNNING', 'BLOCKED', 'CANCELLED'],
  QUEUED: ['RUNNING', 'BLOCKED', 'CANCELLED'],
  RUNNING: ['REVIEW', 'FAILED', 'RETRYING', 'AWAITING_APPROVAL', 'BLOCKED', 'CANCELLED'],
  REVIEW: ['VERIFIED', 'RETRYING', 'FAILED', 'AWAITING_APPROVAL', 'CANCELLED'],
  VERIFIED: ['COMPLETED', 'AWAITING_APPROVAL', 'RETRYING', 'CANCELLED'],
  COMPLETED: [], // terminal
  BLOCKED: ['READY', 'QUEUED', 'CANCELLED'],
  FAILED: ['RETRYING', 'CANCELLED'],
  RETRYING: ['QUEUED', 'RUNNING', 'FAILED', 'CANCELLED'],
  AWAITING_APPROVAL: ['VERIFIED', 'COMPLETED', 'CANCELLED', 'FAILED'],
  CANCELLED: [], // terminal
};

export function assertValidTaskTransition(from: Phase4TaskState, to: Phase4TaskState): void {
  if (from === to) return;
  const allowed = ALLOWED_TASK_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid task state transition: ${from} → ${to}. Allowed: ${allowed.join(', ') || 'none (terminal)'}`);
  }
}

export const AgentActionRequestSchema = z.object({
  actionId: z.string().min(4).max(120),
  agentId: z.string().min(2).max(120),
  companyId: z.number().int().positive(),
  projectId: z.number().int().positive(),
  taskId: z.string().min(2).max(120),
  actionType: z.enum([
    'company_query',
    'project_mutation',
    'communication',
    'artifact_write',
    'validation',
    'governance',
  ]),
  toolName: z.string().min(2).max(80),
  parameters: z.record(z.string(), z.unknown()),
  expectedResult: z.string().min(2).max(500),
  approvalRequired: z.boolean(),
  status: z.enum(['proposed', 'validated', 'executing', 'completed', 'denied', 'failed', 'awaiting_approval']),
});

export type AgentActionRequest = z.infer<typeof AgentActionRequestSchema>;

export function createActionRequest(params: {
  agentId: string;
  companyId: number;
  projectId: number;
  taskId: string;
  actionType: AgentActionRequest['actionType'];
  toolName: string;
  parameters: Record<string, unknown>;
  expectedResult: string;
  approvalRequired?: boolean;
}): AgentActionRequest {
  const action: AgentActionRequest = {
    actionId: `act_${crypto.randomBytes(6).toString('hex')}`,
    agentId: params.agentId,
    companyId: params.companyId,
    projectId: params.projectId,
    taskId: params.taskId,
    actionType: params.actionType,
    toolName: params.toolName,
    parameters: params.parameters,
    expectedResult: params.expectedResult.slice(0, 500),
    approvalRequired: Boolean(params.approvalRequired),
    status: params.approvalRequired ? 'awaiting_approval' : 'proposed',
  };
  return AgentActionRequestSchema.parse(action);
}

export interface Phase4ResourceLimits {
  maxModelCalls: number;
  maxConcurrentAgents: number;
  maxRetries: number;
  maxContextChars: number;
  maxWorkflowDurationMs: number;
  maxArtifactBytes: number;
}

export const DEFAULT_FREE_TIER_LIMITS: Phase4ResourceLimits = {
  maxModelCalls: 6, // Quota-smart free-tier budget per workflow
  maxConcurrentAgents: 1, // Sequential saves quota and prevents race errors
  maxRetries: 1,
  maxContextChars: 14_000,
  maxWorkflowDurationMs: 8 * 60 * 1000,
  maxArtifactBytes: 450_000,
};

/**
 * Shared Project Context Manager
 * Bounds context strictly and wraps stored artifacts/messages as untrusted data
 * so prompt injection inside generated code or prior notes cannot grant privileges.
 */
export function buildBoundedProjectContext(params: {
  founderInstruction: string;
  requirementsSummary?: string;
  architectureSummary?: string;
  assignedTask?: { title: string; deliverable: string };
  dependencyOutputs?: Array<{ agent: string; summary: string }>;
  fileList?: string[];
  reviewFindings?: string[];
  previousErrors?: string[];
  companyPolicies?: string;
  maxChars?: number;
}): string {
  const maxChars = params.maxChars ?? DEFAULT_FREE_TIER_LIMITS.maxContextChars;
  const sections: string[] = [
    `[FOUNDER_INSTRUCTION]\n${params.founderInstruction.slice(0, 2000)}`,
  ];
  if (params.companyPolicies) {
    sections.push(`[COMPANY_POLICY]\n${params.companyPolicies.slice(0, 800)}`);
  }
  if (params.assignedTask) {
    sections.push(`[ASSIGNED_TASK]\nTitle: ${params.assignedTask.title}\nExpected Deliverable: ${params.assignedTask.deliverable}`);
  }
  const wrapUntrusted = (type: string, body: string, maxLen: number) => {
    const safe = body.slice(0, maxLen).replace(/<\/?untrusted_project_context/gi, '<_untrusted_project_context');
    return `<untrusted_project_context type="${type}">\n${safe}\n</untrusted_project_context>`;
  };
  if (params.requirementsSummary) {
    sections.push(wrapUntrusted('requirements', params.requirementsSummary, 2500));
  }
  if (params.architectureSummary) {
    sections.push(wrapUntrusted('architecture', params.architectureSummary, 2500));
  }
  if (params.dependencyOutputs?.length) {
    const depText = params.dependencyOutputs
      .slice(-5)
      .map((d) => `- ${d.agent}: ${d.summary.slice(0, 600)}`)
      .join('\n');
    sections.push(wrapUntrusted('dependencies', depText, 3000));
  }
  if (params.fileList?.length) {
    sections.push(wrapUntrusted('workspace_files', params.fileList.slice(0, 50).join(', '), 2000));
  }
  if (params.reviewFindings?.length) {
    sections.push(wrapUntrusted('reviews', params.reviewFindings.slice(-6).join('\n'), 2500));
  }
  if (params.previousErrors?.length) {
    sections.push(wrapUntrusted('errors', params.previousErrors.slice(-5).join('\n'), 2000));
  }

  const joined = sections.join('\n\n');
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n...[truncated to budget]` : joined;
}
