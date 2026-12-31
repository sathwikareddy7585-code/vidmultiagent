import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UserPlus,
  Wrench,
} from 'lucide-react';
import {
  apiJsonRequest,
  apiJsonRequestWithRetry,
  shouldFallbackToSupabaseClient,
} from '../../lib/apiClient.ts';
import { ensureAnonymousSession } from '../../lib/supabase.ts';
import {
  appendAuditLog,
  appendExecutionLog,
  appendTestResult,
  createDynamicAgent,
  createIdempotentWorkflow,
  createProject as sbCreateProject,
  listAgents,
  listDepartments,
  listProjects,
  listWorkflowsForProject,
  listWorkflowSteps,
  recordDecision,
  recordUsage,
  requestApproval,
  saveArtifact,
  saveReport,
  sendMessage,
  stableNumericId,
  subscribeCompanyTable,
  updateWorkflowCheckpoint,
  upsertIdempotentTask,
  upsertWorkflowStep,
  type SbAgent,
  type SbDepartment,
  type SbWorkflow,
} from '../../lib/supabase/index.ts';
import type {
  Agent,
  ChainRunTrace,
  ChainStepRecord,
  Company,
  Department,
  ViewKey,
  WorkflowLimitsSnapshot,
} from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

const STAGE_LABELS: Record<ChainStepRecord['stage'], string> = {
  founder_directive: 'Founder Directive',
  ceo_delegation: 'CEO Strategic Delegation',
  department_head_breakdown: 'Department Head Breakdown',
  team_lead_assignment: 'Team Lead Assignment',
  employee_execution: 'AI Employee Execution',
  team_lead_review: 'Team Lead Review',
  employee_revision: 'Bounded Employee Revision',
  department_report: 'Department Report',
  ceo_synthesis: 'CEO Executive Synthesis',
};

const QUICK_DIRECTIVES = [
  'Prepare an actionable Q1 discovery call checklist and qualification criteria for prospective customers evaluating our MVP.',
  'Draft a concise onboarding runbook covering week-one milestones, customer handoff gates, and SLA escalation paths.',
  'Audit our core product launch readiness risks and propose three measurable mitigations with owners.',
];

type ChainStepKey =
  | 'ceo_delegation'
  | 'department_head_breakdown'
  | 'team_lead_assignment'
  | 'employee_execution'
  | 'team_lead_review'
  | 'employee_revision'
  | 'department_report'
  | 'ceo_synthesis';

interface SavedCheckpointPayload {
  directive: string;
  departmentId: string;
  departmentName: string;
  departmentCode: string;
  completedSteps: Partial<Record<ChainStepKey, Record<string, unknown>>>;
  failedStep?: ChainStepKey | null;
  revisionCount: number;
  reviewVerdict?: string | null;
  steps: ChainStepRecord[];
  approvalCreated?: boolean;
}

interface ResumableWorkflowSummary {
  workflowId: string;
  projectId: string;
  name: string;
  status: SbWorkflow['status'];
  currentStage: string;
  errorMessage?: string;
  checkpoint?: SavedCheckpointPayload;
}

function safeParseCheckpoint(raw?: string): SavedCheckpointPayload | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as SavedCheckpointPayload;
    if (parsed && typeof parsed.directive === 'string' && parsed.completedSteps) {
      return parsed;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function pickHierarchyActors(
  sbDepts: SbDepartment[],
  sbAgents: SbAgent[],
  requestedDeptNumericId: string,
  preferredDeptName?: string,
) {
  const ceo = sbAgents.find((a) => a.tier === 'ceo');
  let dept: SbDepartment | undefined;
  if (requestedDeptNumericId) {
    dept = sbDepts.find((d) => String(stableNumericId(d.id)) === requestedDeptNumericId);
  }
  if (!dept && preferredDeptName) {
    const lower = preferredDeptName.toLowerCase();
    dept = sbDepts.find(
      (d) =>
        d.name.toLowerCase() === lower ||
        d.name.toLowerCase().includes(lower) ||
        lower.includes(d.name.toLowerCase()) ||
        d.code.toLowerCase() === lower,
    );
  }
  dept = dept || sbDepts[0];
  if (!dept) {
    throw new Error('No departments found in Supabase for this company. Re-initialize or verify departments first.');
  }
  const deptAgents = sbAgents.filter((a) => a.departmentId === dept!.id);
  const head =
    deptAgents.find((a) => a.id === dept!.headAgentId) ||
    deptAgents.find((a) => a.tier === 'head' || a.tier === 'executive') ||
    deptAgents[0];
  const lead =
    deptAgents.find((a) => a.id === dept!.teamLeadAgentId) ||
    deptAgents.find((a) => a.tier === 'lead') ||
    head;
  const employee =
    deptAgents.find((a) => a.tier === 'employee') ||
    lead ||
    head;

  return {
    dept,
    ceoName: ceo ? `${ceo.name} (${ceo.designation})` : 'Elena Vance (CEO)',
    headName: head ? `${head.name} (${head.designation})` : `${dept.name} Head`,
    leadName: lead ? `${lead.name} (${lead.designation})` : `${dept.name} Team Lead`,
    employeeName: employee ? `${employee.name} (${employee.designation})` : `${dept.name} Specialist`,
    employeeId: employee?.id,
  };
}

export function ActivationView({
  company,
  refreshKey,
  onNavigate,
}: {
  company: Company;
  refreshKey: number;
  onNavigate: (view: ViewKey) => void;
}) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [sbDeptsCache, setSbDeptsCache] = useState<SbDepartment[]>([]);
  const [sbAgentsCache, setSbAgentsCache] = useState<SbAgent[]>([]);
  const [limitsData, setLimitsData] = useState<WorkflowLimitsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  // Chain launcher state
  const [directive, setDirective] = useState(QUICK_DIRECTIVES[0]);
  const [targetDeptId, setTargetDeptId] = useState('');
  const [runningChain, setRunningChain] = useState(false);
  const [activeStageNote, setActiveStageNote] = useState<string | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [trace, setTrace] = useState<ChainRunTrace | null>(null);
  const [savedWorkflows, setSavedWorkflows] = useState<ResumableWorkflowSummary[]>([]);
  const [activeWfMeta, setActiveWfMeta] = useState<{ projectId: string; workflowId: string } | null>(null);
  const controlRef = useRef<'run' | 'pause' | 'cancel'>('run');

  // Dynamic employee generator state
  const [hireDeptId, setHireDeptId] = useState('');
  const [hireCount, setHireCount] = useState(1);
  const [focusArea, setFocusArea] = useState('');
  const [hiring, setHiring] = useState(false);
  const [hireResult, setHireResult] = useState<{ employees: Agent[]; rationale: string; durationMs: number } | null>(null);
  const [hireError, setHireError] = useState<string | null>(null);

  // Department repair state
  const [repairing, setRepairing] = useState(false);
  const [repairMessage, setRepairMessage] = useState<string | null>(null);

  const sbCompanyId = company.supabaseId;
  const [supabaseMode, setSupabaseMode] = useState(Boolean(sbCompanyId));

  const loadFromSupabase = async (targetSbId: string) => {
    const [sbDepts, sbAgents, sbProjects] = await Promise.all([
      listDepartments(targetSbId, 50),
      listAgents(targetSbId, 120),
      listProjects(targetSbId, 15).catch(() => []),
    ]);
    setSbDeptsCache(sbDepts);
    setSbAgentsCache(sbAgents);

    const mapped: Department[] = sbDepts.map((d) => ({
      id: stableNumericId(d.id),
      companyId: company.id,
      name: d.name,
      slug: d.slug,
      code: d.code,
      description: d.description || '',
      objectives: d.objectives || '',
      headAgentId: null,
      teamLeadAgentId: null,
      budgetAllocated: String(d.budgetAllocated ?? 0),
      isRecommended: false,
      kpiSummary: d.kpiSummary ?? null,
    }));
    setDepartments(mapped);
    if (!hireDeptId && mapped.length > 0) setHireDeptId(String(mapped[0].id));

    const recentExecs: WorkflowLimitsSnapshot['recentExecutions'] = [];
    const resumables: ResumableWorkflowSummary[] = [];

    const primaryProject = sbProjects[0];
    if (primaryProject) {
      const wfs = await listWorkflowsForProject(targetSbId, primaryProject.id, 10).catch(() => []);
      for (const wf of wfs) {
        const cp = safeParseCheckpoint(wf.checkpoint);
        if (cp) {
          resumables.push({
            workflowId: wf.id,
            projectId: primaryProject.id,
            name: wf.name,
            status: wf.status,
            currentStage: wf.currentStage || 'pending',
            errorMessage: wf.errorMessage,
            checkpoint: cp,
          });
        }
        const steps = await listWorkflowSteps(targetSbId, primaryProject.id, wf.id, 12).catch(() => []);
        for (const st of steps) {
          recentExecs.push({
            id: stableNumericId(st.id),
            agentName: st.assignedAgent || 'Agent',
            workflowName: st.stepKey,
            status: st.status === 'review' ? 'running' : st.status === 'paused' || st.status === 'cancelled' ? 'failed' : st.status,
            durationMs: st.durationMs ?? null,
            retryCount: Math.max(0, st.attemptCount - 1),
            inputSummary: wf.name,
            outputSummary: st.checkpoint ? st.checkpoint.slice(0, 140) : null,
            errorMessage: st.errorMessage ?? null,
            createdAt: st.createdAt || new Date().toISOString(),
          });
        }
      }
    }

    setSavedWorkflows(resumables.slice(0, 5));
    setLimitsData({
      departmentCount: sbDepts.length,
      standardDepartmentTarget: 11,
      missingStandardDepartments: [],
      agentCount: sbAgents.length,
      busyAgentCount: sbAgents.filter((a) => a.status === 'busy').length,
      limits: {
        maxChainHops: 9,
        maxRevisions: 1,
        maxAgentTimeoutMs: 48_000,
        maxDynamicEmployeesPerCall: 3,
      },
      recentExecutions: recentExecs.slice(0, 16),
    });
    setSupabaseMode(true);
  };

  const load = async () => {
    setLoading(true);
    setChainError(null);
    try {
      if (sbCompanyId) {
        await loadFromSupabase(sbCompanyId);
        return;
      }
      const [dRes, lRes] = await Promise.all([
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
        apiJsonRequest<WorkflowLimitsSnapshot>(`/api/companies/${company.id}/workflows/limits`),
      ]);
      const list: Department[] = dRes.data.departments ?? [];
      setDepartments(list);
      if (!hireDeptId && list.length > 0) {
        setHireDeptId(String(list[0].id));
      }
      setLimitsData(lRes.data);
      setSupabaseMode(false);
    } catch (err) {
      if (shouldFallbackToSupabaseClient(err) && sbCompanyId) {
        try {
          await loadFromSupabase(sbCompanyId);
          return;
        } catch (sbErr) {
          setChainError(sbErr instanceof Error ? sbErr.message : 'Unable to load departments from Supabase.');
          return;
        }
      }
      setChainError(err instanceof Error ? err.message : 'Unable to load activation workbench data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, sbCompanyId, refreshKey]);

  useEffect(() => {
    if (!sbCompanyId) return;
    return subscribeCompanyTable(sbCompanyId, 'workflow_steps', () => void loadFromSupabase(sbCompanyId));
  }, [sbCompanyId]);

  const executeSupabaseChain = async (options?: {
    resumeWorkflow?: ResumableWorkflowSummary;
  }) => {
    const targetSbId = sbCompanyId;
    if (!targetSbId) throw new Error('Supabase company ID is missing.');
    const session = await ensureAnonymousSession();
    const actorDisplayName =
      (typeof session.user.user_metadata?.display_name === 'string' && session.user.user_metadata.display_name) ||
      session.user.email ||
      'Founder';

    const resume = options?.resumeWorkflow;
    const effectiveDirective = (resume?.checkpoint?.directive || directive).trim();
    if (effectiveDirective.length < 10) {
      throw new Error('Please provide a directive of at least 10 characters.');
    }

    controlRef.current = 'run';
    setRunningChain(true);
    setChainError(null);
    setActiveStageNote('Initializing checkpointed workflow in Supabase...');

    const startedAt = Date.now();
    let projectId = resume?.projectId || '';
    if (!projectId) {
      const existingProjects = await listProjects(targetSbId, 5).catch(() => []);
      if (existingProjects.length > 0) {
        projectId = existingProjects[0].id;
      } else {
        const created = await sbCreateProject(targetSbId, {
          name: `${company.name} — Autonomous Operations`,
          description: effectiveDirective,
          priority: 'high',
        });
        projectId = created.id;
      }
    }

    const workflowId = resume?.workflowId || `wf_chain_${Date.now()}`;
    setActiveWfMeta({ projectId, workflowId });

    const cp: SavedCheckpointPayload = resume?.checkpoint
      ? {
          ...resume.checkpoint,
          completedSteps: { ...resume.checkpoint.completedSteps },
          steps: [...resume.checkpoint.steps],
          failedStep: null,
        }
      : {
          directive: effectiveDirective,
          departmentId: targetDeptId,
          departmentName: '',
          departmentCode: '',
          completedSteps: {},
          failedStep: null,
          revisionCount: 0,
          reviewVerdict: null,
          steps: [
            {
              hop: 0,
              stage: 'founder_directive',
              actorName: actorDisplayName,
              actorRole: 'Founder',
              targetName: 'Elena Vance (CEO)',
              summary: effectiveDirective,
              outputPreview: effectiveDirective.slice(0, 600),
              status: 'completed',
              durationMs: 0,
              retryCount: 0,
              isRealGemini: false,
            },
          ],
          approvalCreated: false,
        };

    const serializeCheckpoint = () => {
      // Keep checkpoint compact under PostgreSQL 8000-char CHECK bound
      const compact: SavedCheckpointPayload = {
        directive: cp.directive.slice(0, 600),
        departmentId: cp.departmentId,
        departmentName: cp.departmentName,
        departmentCode: cp.departmentCode,
        completedSteps: Object.fromEntries(
          Object.entries(cp.completedSteps).map(([k, v]) => [
            k,
            v
              ? {
                  summary: typeof v.summary === 'string' ? v.summary.slice(0, 350) : '',
                  selectedDepartment: v.selectedDepartment,
                  deliverableTitle: v.deliverableTitle,
                  taskTitle: v.taskTitle,
                  verdict: v.verdict,
                  score: v.score,
                  needsFounderApproval: v.needsFounderApproval,
                  needsHumanApproval: v.needsHumanApproval,
                  approvalReason: typeof v.approvalReason === 'string' ? v.approvalReason.slice(0, 200) : undefined,
                }
              : v,
          ]),
        ),
        failedStep: cp.failedStep ?? null,
        revisionCount: cp.revisionCount,
        reviewVerdict: cp.reviewVerdict ?? null,
        steps: cp.steps.slice(-10).map((s) => ({
          ...s,
          summary: s.summary.slice(0, 220),
          outputPreview: '',
        })),
        approvalCreated: cp.approvalCreated,
      };
      return JSON.stringify(compact).slice(0, 7800);
    };

    await createIdempotentWorkflow(targetSbId, projectId, {
      id: workflowId,
      name: `Chain: ${effectiveDirective.slice(0, 72)}`,
      currentStage: 'ceo_delegation',
      checkpoint: serializeCheckpoint(),
    });

    const sbDepts = sbDeptsCache.length > 0 ? sbDeptsCache : await listDepartments(targetSbId, 50);
    const sbAgents = sbAgentsCache.length > 0 ? sbAgentsCache : await listAgents(targetSbId, 120);
    let actors = pickHierarchyActors(
      sbDepts,
      sbAgents,
      cp.departmentId,
      cp.departmentName || undefined,
    );

    const buildPriorContext = () =>
      Object.entries(cp.completedSteps)
        .map(([k, v]) => `[${k}] ${typeof v?.summary === 'string' ? v.summary : ''}`)
        .join('\n\n')
        .slice(-9000);

    const runStep = async (
      stepKey: ChainStepKey,
      hop: number,
      actorName: string,
      actorRole: string,
      targetName: string,
      extra?: { reviewFeedback?: string },
    ): Promise<Record<string, unknown> | null> => {
      if (controlRef.current !== 'run') {
        const nextStatus = controlRef.current === 'pause' ? 'paused' : 'cancelled';
        await updateWorkflowCheckpoint(targetSbId, projectId, workflowId, {
          status: nextStatus,
          currentStage: stepKey,
          checkpoint: serializeCheckpoint(),
          errorMessage: `Workflow ${nextStatus} by Founder before ${stepKey}.`,
        });
        setChainError(`Workflow ${nextStatus}. Saved progress remains in Supabase and can be resumed.`);
        return null;
      }

      if (cp.completedSteps[stepKey]) {
        return cp.completedSteps[stepKey]!;
      }

      setActiveStageNote(`Hop ${hop}: ${STAGE_LABELS[stepKey]} — ${actorName} → ${targetName}`);
      await updateWorkflowCheckpoint(targetSbId, projectId, workflowId, {
        status: 'running',
        currentStage: stepKey,
        checkpoint: serializeCheckpoint(),
      });
      await upsertWorkflowStep(targetSbId, projectId, workflowId, {
        stepKey,
        stepOrder: hop,
        assignedAgent: actorName,
        status: 'running',
        attemptCount: 1,
      });

      try {
        const { data } = await apiJsonRequestWithRetry<{
          actor: string;
          model: string;
          durationMs: number;
          output: Record<string, unknown>;
        }>(
          '/api/ai/step',
          {
            method: 'POST',
            timeoutMs: 55_000,
            body: JSON.stringify({
              stepKey,
              projectName: company.name,
              companyName: company.name,
              industry: company.industry,
              departmentName: actors.dept.name,
              availableDepartments: sbDepts.map((d) => d.name),
              actorName,
              actorRole,
              targetName,
              instruction: cp.directive,
              priorContext: buildPriorContext(),
              reviewFeedback: extra?.reviewFeedback,
              idempotencyKey: `${workflowId}_${stepKey}`,
            }),
          },
          { maxRetries: 2, baseDelayMs: 1200 },
        );

        const out = data.output || {};
        const summary = typeof out.summary === 'string' ? out.summary : 'Completed.';
        cp.completedSteps[stepKey] = out;

        const preview =
          (typeof out.deliverable === 'string' && out.deliverable) ||
          (typeof out.reportMarkdown === 'string' && out.reportMarkdown) ||
          (typeof out.executiveReport === 'string' && out.executiveReport) ||
          (typeof out.delegatedObjective === 'string' && out.delegatedObjective) ||
          (typeof out.workPlan === 'string' && out.workPlan) ||
          (typeof out.taskBrief === 'string' && out.taskBrief) ||
          (typeof out.feedback === 'string' && out.feedback) ||
          '';

        const stepRecord: ChainStepRecord = {
          hop,
          stage: stepKey,
          actorName,
          actorRole,
          targetName,
          summary,
          outputPreview: preview.slice(0, 1200),
          status: 'completed',
          verdict: typeof out.verdict === 'string' ? out.verdict : undefined,
          durationMs: data.durationMs,
          retryCount: 0,
          isRealGemini: true,
        };
        cp.steps = [...cp.steps.filter((s) => s.stage !== stepKey), stepRecord];

        await upsertWorkflowStep(targetSbId, projectId, workflowId, {
          stepKey,
          stepOrder: hop,
          assignedAgent: actorName,
          status: 'completed',
          attemptCount: 1,
          checkpoint: summary.slice(0, 500),
          outputJson: out,
          durationMs: data.durationMs,
        });
        await appendExecutionLog(targetSbId, projectId, {
          stage: stepKey,
          actorName,
          level: 'info',
          message: summary,
          durationMs: data.durationMs,
        });
        await sendMessage(targetSbId, {
          channel: 'executive',
          senderName: actorName,
          receiverLabel: targetName,
          messageType:
            stepKey === 'ceo_delegation' || stepKey === 'department_head_breakdown' || stepKey === 'team_lead_assignment'
              ? 'delegation'
              : stepKey === 'team_lead_review'
                ? 'review'
                : 'report',
          priority: 'high',
          content: preview ? `${summary}\n\n${preview}`.slice(0, 7500) : summary,
        });
        await recordUsage(targetSbId, {
          category: 'ai_call',
          model: data.model,
          operation: stepKey,
          status: 'ok',
        });

        setTrace({
          companyId: company.id,
          directive: cp.directive,
          status: 'completed',
          department: { id: stableNumericId(actors.dept.id), name: actors.dept.name, code: actors.dept.code },
          participants: {
            ceo: actors.ceoName,
            head: actors.headName,
            lead: actors.leadName,
            employee: actors.employeeName,
          },
          reviewVerdict: cp.reviewVerdict ?? null,
          revisionCount: cp.revisionCount,
          totalDurationMs: Date.now() - startedAt,
          taskId: null,
          taskStatus: 'in_progress',
          reportId: null,
          approvalId: null,
          steps: [...cp.steps],
        });

        return out;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cp.failedStep = stepKey;
        await upsertWorkflowStep(targetSbId, projectId, workflowId, {
          stepKey,
          stepOrder: hop,
          assignedAgent: actorName,
          status: 'failed',
          attemptCount: 1,
          errorMessage: msg.slice(0, 1500),
        });
        await updateWorkflowCheckpoint(targetSbId, projectId, workflowId, {
          status: 'failed',
          currentStage: stepKey,
          checkpoint: serializeCheckpoint(),
          errorMessage: msg.slice(0, 1500),
        });
        await appendExecutionLog(targetSbId, projectId, {
          stage: stepKey,
          actorName,
          level: 'error',
          message: msg,
        });
        throw err;
      }
    };

    try {
      const ceoOut = await runStep(
        'ceo_delegation',
        1,
        actors.ceoName,
        'Chief Executive Officer',
        actors.dept.name,
      );
      if (!ceoOut) return;

      const selectedDept = typeof ceoOut.selectedDepartment === 'string' ? ceoOut.selectedDepartment : actors.dept.name;
      if (!cp.departmentId) {
        actors = pickHierarchyActors(sbDepts, sbAgents, '', selectedDept);
      }
      cp.departmentName = actors.dept.name;
      cp.departmentCode = actors.dept.code;

      if (ceoOut.needsFounderApproval && !cp.approvalCreated) {
        await requestApproval(targetSbId, {
          requestedByType: 'agent',
          requestedByName: actors.ceoName,
          category: 'strategic_directive',
          title: `Approve directive execution: ${cp.directive.slice(0, 90)}`,
          description:
            (typeof ceoOut.approvalReason === 'string' && ceoOut.approvalReason) ||
            (typeof ceoOut.summary === 'string' ? ceoOut.summary : 'CEO flagged external action or budget approval required.'),
        });
        cp.approvalCreated = true;
      }

      const headOut = await runStep(
        'department_head_breakdown',
        2,
        actors.headName,
        `${actors.dept.name} Department Head`,
        actors.leadName,
      );
      if (!headOut) return;

      const leadOut = await runStep(
        'team_lead_assignment',
        3,
        actors.leadName,
        `${actors.dept.name} Team Leader`,
        actors.employeeName,
      );
      if (!leadOut) return;

      const idempotentTaskId = `${workflowId}_task`;
      const taskTitle =
        typeof leadOut.taskTitle === 'string' ? leadOut.taskTitle : `${actors.dept.name} Execution Deliverable`;
      await upsertIdempotentTask(targetSbId, projectId, idempotentTaskId, {
        title: taskTitle,
        description: typeof leadOut.taskBrief === 'string' ? leadOut.taskBrief : cp.directive,
        departmentId: actors.dept.id,
        assigneeAgentId: actors.employeeId,
        status: 'in_progress',
        attemptCount: 1,
      });

      const empOut = await runStep(
        'employee_execution',
        4,
        actors.employeeName,
        `${actors.dept.name} Specialist`,
        actors.leadName,
      );
      if (!empOut) return;

      if (empOut.needsHumanApproval && !cp.approvalCreated) {
        await requestApproval(targetSbId, {
          requestedByType: 'agent',
          requestedByName: actors.employeeName,
          category: 'external_action',
          title: `Human approval requested: ${taskTitle.slice(0, 90)}`,
          description:
            (typeof empOut.approvalReason === 'string' && empOut.approvalReason) ||
            'External action, financial commitment, or deployment requires Founder sign-off.',
        });
        cp.approvalCreated = true;
      }

      await upsertIdempotentTask(targetSbId, projectId, idempotentTaskId, {
        title: taskTitle,
        departmentId: actors.dept.id,
        assigneeAgentId: actors.employeeId,
        status: 'under_review',
        resultOutput: typeof empOut.deliverable === 'string' ? empOut.deliverable : String(empOut.summary ?? ''),
        attemptCount: 1,
      });

      const reviewOut = await runStep(
        'team_lead_review',
        5,
        actors.leadName,
        `${actors.dept.name} Quality Reviewer`,
        actors.employeeName,
      );
      if (!reviewOut) return;

      const verdict = typeof reviewOut.verdict === 'string' ? reviewOut.verdict : 'approved';
      cp.reviewVerdict = verdict;

      await appendTestResult(targetSbId, projectId, {
        suiteName: `${actors.dept.name} Team Lead Quality Review`,
        runType: 'integration',
        status: verdict === 'approved' ? 'passed' : 'failed',
        passedCount: verdict === 'approved' ? 1 : 0,
        failedCount: verdict === 'approved' ? 0 : 1,
        output: typeof reviewOut.feedback === 'string' ? reviewOut.feedback : String(reviewOut.summary ?? ''),
      });

      let finalDeliverable = typeof empOut.deliverable === 'string' ? empOut.deliverable : String(empOut.summary ?? '');

      if (verdict === 'changes_requested' && cp.revisionCount < 1) {
        cp.revisionCount = 1;
        const revOut = await runStep(
          'employee_revision',
          6,
          actors.employeeName,
          `${actors.dept.name} Specialist (Revision)`,
          actors.leadName,
          {
            reviewFeedback: typeof reviewOut.feedback === 'string' ? reviewOut.feedback : String(reviewOut.summary ?? ''),
          },
        );
        if (!revOut) return;
        finalDeliverable = typeof revOut.deliverable === 'string' ? revOut.deliverable : finalDeliverable;
      }

      await upsertIdempotentTask(targetSbId, projectId, idempotentTaskId, {
        title: taskTitle,
        departmentId: actors.dept.id,
        assigneeAgentId: actors.employeeId,
        status: verdict === 'blocked' ? 'blocked' : 'completed',
        resultOutput: finalDeliverable,
        reviewNotes: typeof reviewOut.feedback === 'string' ? reviewOut.feedback : undefined,
        attemptCount: 1 + cp.revisionCount,
      });

      await saveArtifact(targetSbId, projectId, {
        id: `${workflowId}_deliverable`,
        title: taskTitle,
        artifactType: 'document',
        path: `deliverables/${actors.dept.code.toLowerCase()}-${workflowId}.md`,
        content: finalDeliverable,
        createdByName: actors.employeeName,
      });

      const deptRepOut = await runStep(
        'department_report',
        7,
        actors.headName,
        `${actors.dept.name} Department Head`,
        actors.ceoName,
      );
      if (!deptRepOut) return;

      const deptReportText =
        typeof deptRepOut.reportMarkdown === 'string' ? deptRepOut.reportMarkdown : String(deptRepOut.summary ?? '');
      await saveArtifact(targetSbId, projectId, {
        id: `${workflowId}_dept_report`,
        title: `${actors.dept.name} Report`,
        artifactType: 'report',
        path: `reports/${actors.dept.code.toLowerCase()}-${workflowId}.md`,
        content: deptReportText,
        createdByName: actors.headName,
      });
      await saveReport(targetSbId, {
        id: `${workflowId}_dept_rpt`,
        departmentId: actors.dept.id,
        projectId,
        reportType: 'department',
        title: `${actors.dept.name} Operational Report`,
        summary: typeof deptRepOut.summary === 'string' ? deptRepOut.summary : '',
        contentMarkdown: deptReportText,
        authorName: actors.headName,
      });

      const ceoSynthOut = await runStep(
        'ceo_synthesis',
        8,
        actors.ceoName,
        'Chief Executive Officer',
        'Founder',
      );
      if (!ceoSynthOut) return;

      const execReport =
        typeof ceoSynthOut.executiveReport === 'string'
          ? ceoSynthOut.executiveReport
          : String(ceoSynthOut.summary ?? '');

      await saveArtifact(targetSbId, projectId, {
        id: `${workflowId}_ceo_report`,
        title: `CEO Executive Synthesis`,
        artifactType: 'report',
        path: `reports/ceo-synthesis-${workflowId}.md`,
        content: execReport,
        createdByName: actors.ceoName,
      });
      await saveReport(targetSbId, {
        id: `${workflowId}_ceo_rpt`,
        projectId,
        reportType: 'executive',
        title: `CEO Executive Synthesis: ${taskTitle.slice(0, 72)}`,
        summary: typeof ceoSynthOut.summary === 'string' ? ceoSynthOut.summary : '',
        contentMarkdown: execReport,
        authorName: actors.ceoName,
      });

      await recordDecision(targetSbId, {
        title: `Completed hierarchy workflow: ${cp.directive.slice(0, 100)}`,
        rationale: typeof ceoSynthOut.summary === 'string' ? ceoSynthOut.summary : execReport.slice(0, 500),
        decidedByName: actors.ceoName,
        category: 'execution',
        impact: 'high',
      });

      if (ceoSynthOut.needsFounderApproval && !cp.approvalCreated) {
        await requestApproval(targetSbId, {
          requestedByType: 'agent',
          requestedByName: actors.ceoName,
          category: 'executive_decision',
          title: `Founder sign-off: ${taskTitle.slice(0, 90)}`,
          description:
            (typeof ceoSynthOut.approvalReason === 'string' && ceoSynthOut.approvalReason) ||
            'CEO recommends Founder approval before external execution or deployment.',
        });
        cp.approvalCreated = true;
      }

      await updateWorkflowCheckpoint(targetSbId, projectId, workflowId, {
        status: 'completed',
        currentStage: 'ceo_synthesis',
        checkpoint: serializeCheckpoint(),
      });
      await appendAuditLog(targetSbId, {
        actorName: actorDisplayName,
        actorType: 'founder',
        action: 'chain_of_command.completed',
        entityType: 'workflow',
        entityId: workflowId,
        details: `Completed hierarchical Gemini execution through ${actors.dept.name} (verdict: ${cp.reviewVerdict}, revisions: ${cp.revisionCount}).`,
        level: 'info',
      });

      setTrace({
        companyId: company.id,
        directive: cp.directive,
        status: 'completed',
        department: { id: stableNumericId(actors.dept.id), name: actors.dept.name, code: actors.dept.code },
        participants: {
          ceo: actors.ceoName,
          head: actors.headName,
          lead: actors.leadName,
          employee: actors.employeeName,
        },
        reviewVerdict: cp.reviewVerdict ?? null,
        revisionCount: cp.revisionCount,
        totalDurationMs: Date.now() - startedAt,
        taskId: stableNumericId(idempotentTaskId),
        taskStatus: verdict === 'blocked' ? 'blocked' : 'completed',
        reportId: stableNumericId(`${workflowId}_ceo_rpt`),
        approvalId: cp.approvalCreated ? 1 : null,
        steps: [...cp.steps],
      });
      await load();
    } finally {
      setActiveStageNote(null);
      setActiveWfMeta(null);
      setRunningChain(false);
    }
  };

  const handleRunChain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (supabaseMode) {
      try {
        await executeSupabaseChain();
      } catch (err) {
        setChainError(err instanceof Error ? err.message : 'Unable to execute chain workflow.');
        await load().catch(() => {});
      }
      return;
    }
    setRunningChain(true);
    setChainError(null);
    setTrace(null);
    try {
      const { data: json } = await apiJsonRequest<{ trace?: ChainRunTrace }>(
        `/api/companies/${company.id}/workflows/chain-of-command`,
        {
          method: 'POST',
          timeoutMs: 180_000,
          body: JSON.stringify({
            directive: directive.trim(),
            departmentId: targetDeptId ? Number(targetDeptId) : null,
          }),
        },
      );
      if (json.trace) setTrace(json.trace);
      await load();
    } catch (err) {
      setChainError(err instanceof Error ? err.message : 'Unable to execute chain workflow');
    } finally {
      setRunningChain(false);
    }
  };

  const handleControl = (action: 'pause' | 'cancel') => {
    controlRef.current = action;
    setActiveStageNote(`Signaled "${action}" — checkpoint will save after the active step completes.`);
  };

  const handleResumeWorkflow = async (wf: ResumableWorkflowSummary) => {
    try {
      await executeSupabaseChain({ resumeWorkflow: wf });
    } catch (err) {
      setChainError(err instanceof Error ? err.message : 'Unable to resume workflow from checkpoint.');
      await load().catch(() => {});
    }
  };

  const handleGenerateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hireDeptId) return;
    setHiring(true);
    setHireError(null);
    setHireResult(null);
    try {
      if (supabaseMode && sbCompanyId) {
        const sbDept = sbDeptsCache.find((d) => String(stableNumericId(d.id)) === hireDeptId);
        if (!sbDept) throw new Error('Selected department was not found in Supabase.');
        const { data } = await apiJsonRequest<{
          rationale: string;
          durationMs: number;
          employees: Array<{
            name: string;
            designation: string;
            responsibilities: string;
            skills: string[];
            systemPrompt: string;
          }>;
        }>('/api/ai/generate-team', {
          method: 'POST',
          timeoutMs: 50_000,
          body: JSON.stringify({
            companyName: company.name,
            industry: company.industry,
            departmentName: sbDept.name,
            departmentObjectives: sbDept.objectives || sbDept.description,
            count: hireCount,
            focusArea: focusArea.trim() || undefined,
          }),
        });
        const createdAgents: Agent[] = [];
        for (const emp of data.employees ?? []) {
          const saved = await createDynamicAgent(sbCompanyId, {
            departmentId: sbDept.id,
            managerAgentId: sbDept.teamLeadAgentId || sbDept.headAgentId,
            name: emp.name,
            designation: emp.designation,
            responsibilities: emp.responsibilities,
            skills: emp.skills,
            systemPrompt: emp.systemPrompt,
          });
          createdAgents.push({
            id: stableNumericId(saved.id),
            companyId: company.id,
            departmentId: stableNumericId(sbDept.id),
            employeeCode: saved.employeeCode,
            name: saved.name,
            designation: saved.designation,
            tier: 'employee',
            managerAgentId: null,
            responsibilities: saved.responsibilities || '',
            skills: saved.skills ?? [],
            systemPrompt: saved.systemPrompt || '',
            status: 'active',
            currentTaskSummary: null,
            performanceHistory: [],
          });
        }
        setHireResult({
          employees: createdAgents,
          rationale: data.rationale || '',
          durationMs: data.durationMs || 0,
        });
        setFocusArea('');
        await load();
        return;
      }

      const { data: json } = await apiJsonRequest<{
        employees?: Agent[];
        rationale?: string;
        durationMs?: number;
      }>(`/api/companies/${company.id}/agents/generate-team`, {
        method: 'POST',
        body: JSON.stringify({
          departmentId: Number(hireDeptId),
          count: hireCount,
          focusArea: focusArea.trim() || undefined,
        }),
      });
      setHireResult({
        employees: json.employees ?? [],
        rationale: json.rationale ?? '',
        durationMs: json.durationMs ?? 0,
      });
      setFocusArea('');
      await load();
    } catch (err) {
      setHireError(err instanceof Error ? err.message : 'Unable to generate employees');
    } finally {
      setHiring(false);
    }
  };

  const handleRepairDepartments = async () => {
    if (supabaseMode && sbCompanyId) {
      setRepairing(true);
      setRepairMessage(null);
      try {
        await loadFromSupabase(sbCompanyId);
        setRepairMessage(`Verified ${departments.length} department(s) directly in Supabase.`);
      } catch (err) {
        setRepairMessage(err instanceof Error ? err.message : 'Failed to verify departments in Supabase');
      } finally {
        setRepairing(false);
      }
      return;
    }
    setRepairing(true);
    setRepairMessage(null);
    try {
      const { data: json } = await apiJsonRequest<{
        addedDepartments?: string[];
        addedAgents?: string[];
        departmentCount?: number;
      }>(`/api/companies/${company.id}/repair-departments`, {
        method: 'POST',
      });
      const addedDepts = json.addedDepartments?.length ?? 0;
      const addedAgents = json.addedAgents?.length ?? 0;
      setRepairMessage(
        addedDepts === 0 && addedAgents === 0
          ? `All ${json.departmentCount} departments and reporting links are already intact.`
          : `Added ${addedDepts} department(s) and ${addedAgents} role(s). Total departments: ${json.departmentCount}.`,
      );
      await load();
    } catch (err) {
      setRepairMessage(err instanceof Error ? err.message : 'Failed to verify departments');
    } finally {
      setRepairing(false);
    }
  };

  if (loading && !limitsData) return <LoadingRows count={6} />;

  const missingDepts = limitsData?.missingStandardDepartments ?? [];
  const isPaused = company.workflowStatus === 'paused';
  const resumable = savedWorkflows.filter((w) => w.status === 'failed' || w.status === 'paused' || w.status === 'running');

  return (
    <div className="space-y-8">
      <PageHeader
        title="AI Activation Workbench"
        description="Run live sequential Gemini workflows through your actual organizational hierarchy, generate specialized AI employees, and enforce execution limits."
        actions={
          <SecondaryButton onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </SecondaryButton>
        }
      />

      {isPaused && (
        <div className="p-3.5 rounded-lg border border-amber-500/40 bg-amber-500/10 flex items-center gap-2.5 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Company workflows are paused by the Founder. Resume workflows in Overview or Settings to run AI agents.</span>
        </div>
      )}

      {/* Top Strip: Guardrails & Department Coverage */}
      <section className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Departments</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {limitsData?.departmentCount ?? departments.length}
            <span className="text-sm font-normal text-slate-500"> / {limitsData?.standardDepartmentTarget ?? 11} core</span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {missingDepts.length === 0 ? 'All core reporting lines present' : `${missingDepts.length} core dept(s) missing`}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">AI Workforce</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {limitsData?.agentCount ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {limitsData?.busyAgentCount ?? 0} actively executing
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Hop & Revision Caps</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {limitsData?.limits.maxChainHops ?? 9} hops · {limitsData?.limits.maxRevisions ?? 1} rev
          </div>
          <div className="mt-1 text-xs text-slate-500">Bounded loops prevent runaway calls</div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Agent Timeout & Retries</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {Math.round((limitsData?.limits.maxAgentTimeoutMs ?? 48000) / 1000)}s · 2 retries
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {supabaseMode ? 'Checkpointed in Supabase (pause/resume)' : 'Exponential backoff, no mock fallbacks'}
          </div>
        </div>
      </section>

      {/* Main Chain of Command Launcher */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-indigo-500" />
              Chain-of-Command Live Execution
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-3xl">
              Executes sequentially via bounded Gemini steps: Founder → CEO → Department Head → Team Lead → AI Employee → Team Lead Review (max 1 revision) → Department Report → CEO Synthesis. Every checkpoint, task, communication, and report is persisted in {supabaseMode ? 'Supabase PostgreSQL (realtime + pause/resume)' : 'PostgreSQL'}.
            </p>
          </div>
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            Real Gemini execution only
          </div>
        </div>

        <form onSubmit={handleRunChain} className="space-y-4">
          <div>
            <FieldLabel>Founder Directive</FieldLabel>
            <textarea
              required
              rows={3}
              minLength={10}
              className={inputClassName}
              value={directive}
              onChange={(e) => setDirective(e.target.value)}
              placeholder="Give the CEO a concrete operational objective to delegate down the hierarchy..."
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {QUICK_DIRECTIVES.map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setDirective(sample)}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline text-left"
                >
                  Preset {idx + 1}: {sample.slice(0, 44)}…
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-4">
            <div className="flex-1 max-w-xs">
              <FieldLabel>Target Department (optional)</FieldLabel>
              <select
                className={inputClassName}
                value={targetDeptId}
                onChange={(e) => setTargetDeptId(e.target.value)}
              >
                <option value="">Let CEO choose department</option>
                {departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              {runningChain && supabaseMode && (
                <>
                  <SecondaryButton type="button" onClick={() => handleControl('pause')}>
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </SecondaryButton>
                  <SecondaryButton type="button" onClick={() => handleControl('cancel')}>
                    Cancel
                  </SecondaryButton>
                </>
              )}
              <PrimaryButton type="submit" disabled={runningChain || isPaused || directive.trim().length < 10}>
                <Play className="w-3.5 h-3.5" />
                {runningChain ? 'Running multi-agent chain...' : 'Launch full chain'}
              </PrimaryButton>
            </div>
          </div>
          {runningChain && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {activeStageNote || 'Executing bounded sequential Gemini agent calls through your reporting hierarchy...'}
              {activeWfMeta ? ` (checkpoint: ${activeWfMeta.workflowId})` : ''}
            </p>
          )}
        </form>

        {chainError && (
          <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
            {chainError}
          </div>
        )}

        {resumable.length > 0 && supabaseMode && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
              Saved checkpoints ready to resume or retry
            </div>
            <div className="space-y-1.5">
              {resumable.map((wf) => (
                <div key={wf.workflowId} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-slate-700 dark:text-slate-300 truncate max-w-xl">
                    <span className="font-mono uppercase text-[10px] mr-2 text-amber-600 dark:text-amber-400">{wf.status}</span>
                    {wf.name} · stopped at <span className="font-mono">{wf.currentStage}</span>
                  </div>
                  <SecondaryButton type="button" onClick={() => void handleResumeWorkflow(wf)} disabled={runningChain || isPaused}>
                    <RotateCcw className="w-3 h-3" />
                    Resume from checkpoint
                  </SecondaryButton>
                </div>
              ))}
            </div>
          </div>
        )}

        {trace && (
          <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  Chain {trace.status}
                </span>
                <span>·</span>
                <span>Dept: {trace.department.name}</span>
                <span>·</span>
                <span>Verdict: {trace.reviewVerdict ?? 'n/a'}</span>
                <span>·</span>
                <span className="font-mono tabular-nums">Revisions: {trace.revisionCount}</span>
                <span>·</span>
                <span className="font-mono tabular-nums">Total: {(trace.totalDurationMs / 1000).toFixed(1)}s</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {trace.taskId && (
                  <button
                    type="button"
                    onClick={() => onNavigate('tasks')}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-mono tabular-nums"
                  >
                    Tasks
                  </button>
                )}
                {trace.reportId && (
                  <button
                    type="button"
                    onClick={() => onNavigate('reports')}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-mono tabular-nums"
                  >
                    Reports
                  </button>
                )}
                {trace.approvalId && (
                  <button
                    type="button"
                    onClick={() => onNavigate('overview')}
                    className="text-amber-600 dark:text-amber-400 hover:underline font-mono tabular-nums"
                  >
                    Approval queued
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('communications')}
                  className="text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  View communications
                </button>
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800">
              {trace.steps.map((step) => (
                <div key={`${step.hop}-${step.stage}`} className="p-4 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                      <span className="font-mono tabular-nums text-slate-500">Hop {step.hop}</span>
                      <span>{STAGE_LABELS[step.stage]}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-600 dark:text-slate-300 font-normal inline-flex items-center gap-1">
                        {step.actorName}
                        <ArrowRight className="w-3 h-3 text-slate-400" />
                        {step.targetName}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-slate-500">
                      {step.verdict && <span className="font-sans text-indigo-600 dark:text-indigo-400">{step.verdict}</span>}
                      <span>{(step.durationMs / 1000).toFixed(1)}s</span>
                      {step.retryCount > 0 && <span>{step.retryCount} retry</span>}
                    </div>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300">{step.summary}</p>
                  {step.outputPreview && (
                    <pre className="whitespace-pre-wrap font-sans text-xs bg-slate-50 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800/80 rounded p-3 text-slate-700 dark:text-slate-300 max-h-40 overflow-y-auto">
                      {step.outputPreview}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Two-Column Secondary Tools */}
      <div className="grid lg:grid-cols-2 gap-6">
        {/* Dynamic AI Employee Generator */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-indigo-500" />
              Dynamic AI Employee Generator (CHRO)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Ask Gemini as CHRO to design specialized virtual AI employees with unique system prompts, reporting directly to the department Team Lead.
            </p>
          </div>

          <form onSubmit={handleGenerateTeam} className="space-y-3">
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <FieldLabel>Department</FieldLabel>
                <select className={inputClassName} value={hireDeptId} onChange={(e) => setHireDeptId(e.target.value)} required>
                  {departments.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel>Count (1–3)</FieldLabel>
                <select
                  className={inputClassName}
                  value={String(hireCount)}
                  onChange={(e) => setHireCount(Number(e.target.value))}
                >
                  <option value="1">1 agent</option>
                  <option value="2">2 agents</option>
                  <option value="3">3 agents</option>
                </select>
              </div>
            </div>
            <div>
              <FieldLabel>Specialization Focus (optional)</FieldLabel>
              <input
                className={inputClassName}
                value={focusArea}
                onChange={(e) => setFocusArea(e.target.value)}
                placeholder="e.g., outbound call script QA, API latency profiling, SMB churn defense"
              />
            </div>
            <PrimaryButton type="submit" disabled={hiring || isPaused || !hireDeptId}>
              <UserPlus className="w-3.5 h-3.5" />
              {hiring ? 'Generating via Gemini...' : 'Generate specialized roles'}
            </PrimaryButton>
          </form>

          {hireError && (
            <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
              {hireError}
            </div>
          )}

          {hireResult && (
            <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                Created {hireResult.employees.length} AI employee(s) in {(hireResult.durationMs / 1000).toFixed(1)}s
              </div>
              <p className="text-slate-600 dark:text-slate-400">{hireResult.rationale}</p>
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {hireResult.employees.map((emp) => (
                  <li key={emp.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">{emp.name}</div>
                      <div className="text-slate-500">{emp.designation}</div>
                    </div>
                    <span className="font-mono text-slate-500">{emp.employeeCode}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* Department Coverage & Repair */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Wrench className="w-4 h-4 text-indigo-500" />
              Hierarchy & Department Integrity
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Idempotently checks all 11 standard departments, Department Heads, Team Leads, and reporting links without overwriting existing records.
            </p>
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-2">
            <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-slate-800">
              <span>Current departments in {supabaseMode ? 'Supabase PostgreSQL' : 'PostgreSQL'}</span>
              <span className="font-mono tabular-nums font-medium">{limitsData?.departmentCount ?? 0}</span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-slate-800">
              <span>Standard core departments missing</span>
              <span className="font-mono tabular-nums font-medium">{missingDepts.length}</span>
            </div>
            {missingDepts.length > 0 && (
              <p className="text-amber-700 dark:text-amber-300">
                Missing: {missingDepts.map((m) => m.name).join(', ')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <SecondaryButton onClick={() => void handleRepairDepartments()} disabled={repairing}>
              <Wrench className="w-3.5 h-3.5" />
              {repairing ? 'Checking...' : 'Verify & repair 11 departments'}
            </SecondaryButton>
            <SecondaryButton onClick={() => onNavigate('org_chart')}>
              Open Org Chart
            </SecondaryButton>
          </div>

          {repairMessage && (
            <p className="text-xs text-emerald-700 dark:text-emerald-400">{repairMessage}</p>
          )}
        </section>
      </div>

      {/* Recent Gemini Agent Executions */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent AI Agent Executions</h2>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Last {limitsData?.recentExecutions.length ?? 0} runs
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="px-5 py-2.5 font-medium">ID</th>
                <th className="px-5 py-2.5 font-medium">Agent</th>
                <th className="px-5 py-2.5 font-medium">Workflow</th>
                <th className="px-5 py-2.5 font-medium">Status</th>
                <th className="px-5 py-2.5 font-medium text-right">Duration</th>
                <th className="px-5 py-2.5 font-medium text-right">Retries</th>
                <th className="px-5 py-2.5 font-medium">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {(limitsData?.recentExecutions ?? []).length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-6 text-center text-slate-500">
                    No Gemini executions recorded yet. Launch a chain-of-command workflow above to see real execution traces.
                  </td>
                </tr>
              ) : (
                limitsData?.recentExecutions.map((exec) => (
                  <tr key={exec.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                    <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500">#{exec.id}</td>
                    <td className="px-5 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">{exec.agentName}</td>
                    <td className="px-5 py-2.5 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">{exec.workflowName}</td>
                    <td className="px-5 py-2.5"><StatusText status={exec.status} /></td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {exec.durationMs != null ? `${(exec.durationMs / 1000).toFixed(1)}s` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-500">{exec.retryCount}</td>
                    <td className="px-5 py-2.5 text-slate-600 dark:text-slate-400 max-w-sm truncate">
                      {exec.errorMessage ?? exec.outputSummary ?? exec.inputSummary}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
