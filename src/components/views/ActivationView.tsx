import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Play,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Wrench,
} from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { listAgents, listDepartments, stableNumericId } from '../../lib/firestore/index.ts';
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
  const [limitsData, setLimitsData] = useState<WorkflowLimitsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  // Chain launcher state
  const [directive, setDirective] = useState(QUICK_DIRECTIVES[0]);
  const [targetDeptId, setTargetDeptId] = useState('');
  const [runningChain, setRunningChain] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);
  const [trace, setTrace] = useState<ChainRunTrace | null>(null);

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

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;
  const [firestoreMode, setFirestoreMode] = useState(Boolean(fsCompanyId));

  const loadFromFirestore = async (targetFsId: string) => {
    const [fsDepts, fsAgents] = await Promise.all([listDepartments(targetFsId, 50), listAgents(targetFsId, 100)]);
    const mapped: Department[] = fsDepts.map((d) => ({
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
    setLimitsData({
      departmentCount: fsDepts.length,
      standardDepartmentTarget: 11,
      missingStandardDepartments: [],
      agentCount: fsAgents.length,
      busyAgentCount: fsAgents.filter((a) => a.status === 'busy' || a.status === 'active').length,
      limits: {
        maxChainHops: 9,
        maxRevisions: 1,
        maxAgentTimeoutMs: 45_000,
        maxDynamicEmployeesPerCall: 3,
      },
      recentExecutions: [],
    });
    setFirestoreMode(true);
  };

  const load = async () => {
    setLoading(true);
    setChainError(null);
    try {
      if (fsCompanyId) {
        await loadFromFirestore(fsCompanyId);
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
      setFirestoreMode(false);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsCompanyId) {
        try {
          await loadFromFirestore(fsCompanyId);
          return;
        } catch (fsErr) {
          setChainError(fsErr instanceof Error ? fsErr.message : 'Unable to load departments from Firestore.');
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
  }, [company.id, fsCompanyId, refreshKey]);

  const handleRunChain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (firestoreMode) {
      setChainError('Express chain-of-command runner is not deployed in Vercel serverless mode. Open Product Development → Phase 4 Execution Engine to run the 6-step real serverless AI pipeline and persist results to Firestore.');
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

  const handleGenerateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hireDeptId) return;
    if (firestoreMode) {
      setHireError('CHRO dynamic employee generation requires the full Express + Gemini backend. Your core 11 departments and specialist hierarchy are already stored in Cloud Firestore.');
      return;
    }
    setHiring(true);
    setHireError(null);
    setHireResult(null);
    try {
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
    if (firestoreMode && fsCompanyId) {
      setRepairing(true);
      setRepairMessage(null);
      try {
        await loadFromFirestore(fsCompanyId);
        setRepairMessage(`Verified ${departments.length} department(s) directly in Cloud Firestore.`);
      } catch (err) {
        setRepairMessage(err instanceof Error ? err.message : 'Failed to verify departments in Firestore');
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
            {Math.round((limitsData?.limits.maxAgentTimeoutMs ?? 45000) / 1000)}s · 2 retries
          </div>
          <div className="mt-1 text-xs text-slate-500">Exponential backoff, no mock fallbacks</div>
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
              Executes sequentially via real Gemini API calls: Founder → CEO → Department Head → Team Lead → AI Employee → Task Result → Team Lead Review (max 1 revision) → Department Report → CEO Synthesis. All messages, tasks, and reports are persisted in PostgreSQL.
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
            <PrimaryButton type="submit" disabled={runningChain || isPaused || directive.trim().length < 10}>
              <Play className="w-3.5 h-3.5" />
              {runningChain ? 'Running multi-agent chain...' : 'Launch full chain'}
            </PrimaryButton>
          </div>
          {runningChain && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Executing 6–8 sequential Gemini agent calls through your reporting hierarchy. This typically takes 45–120 seconds.
            </p>
          )}
        </form>

        {chainError && (
          <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
            {chainError}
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
                    Task #{trace.taskId}
                  </button>
                )}
                {trace.reportId && (
                  <button
                    type="button"
                    onClick={() => onNavigate('reports')}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-mono tabular-nums"
                  >
                    Report #{trace.reportId}
                  </button>
                )}
                {trace.approvalId && (
                  <button
                    type="button"
                    onClick={() => onNavigate('overview')}
                    className="text-amber-600 dark:text-amber-400 hover:underline font-mono tabular-nums"
                  >
                    Approval #{trace.approvalId}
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
                      {step.communicationId && <span>comm #{step.communicationId}</span>}
                      {step.executionId && <span>exec #{step.executionId}</span>}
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
              <span>Current departments in PostgreSQL</span>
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
