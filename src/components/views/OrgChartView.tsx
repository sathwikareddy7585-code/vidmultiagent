import { useEffect, useState } from 'react';
import { RefreshCw, UserPlus, Wrench } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { listAgents, listDepartments, stableNumericId } from '../../lib/firestore/index.ts';
import type {
  Agent,
  AgentExecution,
  Communication,
  Company,
  Department,
  Task,
  WorkflowLimitsSnapshot,
} from '../../types.ts';
import { LoadingRows, Modal, PageHeader, SecondaryButton, StatusText } from '../ui.tsx';

export function OrgChartView({ company, refreshKey = 0 }: { company: Company; refreshKey?: number }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [communications, setCommunications] = useState<Communication[]>([]);
  const [limits, setLimits] = useState<WorkflowLimitsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Agent | null>(null);
  const [generatingDeptId, setGeneratingDeptId] = useState<number | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;
  const [firestoreMode, setFirestoreMode] = useState(Boolean(fsCompanyId));

  const loadFromFirestore = async (targetFsId: string) => {
    const [fsDepts, fsAgents] = await Promise.all([listDepartments(targetFsId, 50), listAgents(targetFsId, 100)]);
    const deptIdMap = new Map<string, number>();
    const agentIdMap = new Map<string, number>();
    for (const d of fsDepts) deptIdMap.set(d.id, stableNumericId(d.id));
    for (const a of fsAgents) agentIdMap.set(a.id, stableNumericId(a.id));
    setDepartments(
      fsDepts.map((d) => ({
        id: deptIdMap.get(d.id)!,
        companyId: company.id,
        name: d.name,
        slug: d.slug,
        code: d.code,
        description: d.description || '',
        objectives: d.objectives || '',
        headAgentId: d.headAgentId ? (agentIdMap.get(d.headAgentId) ?? null) : null,
        teamLeadAgentId: d.teamLeadAgentId ? (agentIdMap.get(d.teamLeadAgentId) ?? null) : null,
        budgetAllocated: String(d.budgetAllocated ?? 0),
        isRecommended: false,
        kpiSummary: d.kpiSummary ?? null,
      })),
    );
    setAgents(
      fsAgents.map((a) => ({
        id: agentIdMap.get(a.id)!,
        companyId: company.id,
        departmentId: a.departmentId ? (deptIdMap.get(a.departmentId) ?? null) : null,
        employeeCode: a.employeeCode,
        name: a.name,
        designation: a.designation,
        tier: a.tier,
        managerAgentId: a.managerAgentId ? (agentIdMap.get(a.managerAgentId) ?? null) : null,
        responsibilities: a.responsibilities || '',
        skills: a.skills || [],
        systemPrompt: a.systemPrompt || '',
        status: a.status === 'inactive' || a.status === 'busy' ? a.status : 'active',
        currentTaskSummary: a.currentTaskSummary || null,
        performanceHistory: [],
      })),
    );
    setTasks([]);
    setCommunications([]);
    setLimits({
      departmentCount: fsDepts.length,
      standardDepartmentTarget: 11,
      missingStandardDepartments: [],
      agentCount: fsAgents.length,
      busyAgentCount: fsAgents.filter((a) => a.status === 'busy').length,
      limits: { maxChainHops: 9, maxRevisions: 1, maxAgentTimeoutMs: 45_000, maxDynamicEmployeesPerCall: 3 },
      recentExecutions: [],
    });
    setFirestoreMode(true);
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      if (fsCompanyId) {
        await loadFromFirestore(fsCompanyId);
        return;
      }
      const [aRes, dRes, tRes, cRes, lRes] = await Promise.all([
        apiJsonRequest<{ agents?: Agent[] }>(`/api/companies/${company.id}/agents`),
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
        apiJsonRequest<{ tasks?: Task[] }>(`/api/companies/${company.id}/tasks`),
        apiJsonRequest<{ communications?: Communication[] }>(`/api/companies/${company.id}/communications`),
        apiJsonRequest<WorkflowLimitsSnapshot>(`/api/companies/${company.id}/workflows/limits`),
      ]);
      setAgents(aRes.data.agents ?? []);
      setDepartments(dRes.data.departments ?? []);
      setTasks(tRes.data.tasks ?? []);
      setCommunications(cRes.data.communications ?? []);
      setLimits(lRes.data);
      setFirestoreMode(false);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsCompanyId) {
        try {
          await loadFromFirestore(fsCompanyId);
          return;
        } catch (fsErr) {
          setError(fsErr instanceof Error ? fsErr.message : 'Unable to load org chart from Firestore.');
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Unable to load organization chart.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId, refreshKey]);

  const handleGenerateOne = async (dept: Department) => {
    if (firestoreMode) {
      setError('CHRO specialist generation requires the Express + Gemini backend. Your core organization is active in Cloud Firestore.');
      return;
    }
    setGeneratingDeptId(dept.id);
    setError(null);
    setNotice(null);
    try {
      const { data: json } = await apiJsonRequest<{ employees?: Agent[] }>(
        `/api/companies/${company.id}/agents/generate-team`,
        {
          method: 'POST',
          body: JSON.stringify({ departmentId: dept.id, count: 1 }),
        },
      );
      const created: Agent[] = json.employees ?? [];
      setNotice(
        created.length > 0
          ? `Added ${created[0].name} (${created[0].designation}) to ${dept.name}.`
          : `Updated staffing for ${dept.name}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate AI specialist');
    } finally {
      setGeneratingDeptId(null);
    }
  };

  const handleRepair = async () => {
    if (firestoreMode && fsCompanyId) {
      setRepairing(true);
      setError(null);
      try {
        await loadFromFirestore(fsCompanyId);
        setNotice('Verified departments and reporting hierarchy directly from Cloud Firestore.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to verify Firestore hierarchy.');
      } finally {
        setRepairing(false);
      }
      return;
    }
    setRepairing(true);
    setError(null);
    setNotice(null);
    try {
      const { data: json } = await apiJsonRequest<{
        addedDepartments?: string[];
        addedAgents?: string[];
        departmentCount?: number;
      }>(`/api/companies/${company.id}/repair-departments`, { method: 'POST' });
      const addedDepts = json.addedDepartments?.length ?? 0;
      const addedAgents = json.addedAgents?.length ?? 0;
      setNotice(
        addedDepts === 0 && addedAgents === 0
          ? `Verified all ${json.departmentCount} departments and reporting links.`
          : `Added ${addedDepts} missing department(s) and ${addedAgents} role(s).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to repair departments');
    } finally {
      setRepairing(false);
    }
  };

  if (loading && agents.length === 0) return <LoadingRows count={6} />;

  const ceo = agents.find((a) => a.tier === 'ceo');
  const deptName = (id: number | null) => departments.find((d) => d.id === id)?.name ?? 'Executive';
  const managerName = (id: number | null) => {
    if (!id) return 'Human Founder';
    return agents.find((a) => a.id === id)?.name ?? 'CEO';
  };

  const agentTaskCounts = (agentId: number) => {
    const owned = tasks.filter((t) => t.assigneeAgentId === agentId);
    const open = owned.filter((t) => t.status !== 'completed' && t.status !== 'rejected').length;
    const completed = owned.filter((t) => t.status === 'completed').length;
    return { open, completed };
  };

  const missingCount = limits?.missingStandardDepartments.length ?? 0;

  const selectedComms = selected
    ? communications
        .filter((c) => c.senderName.includes(selected.name) || c.receiverLabel.includes(selected.name))
        .slice(0, 6)
    : [];
  const selectedExecs: AgentExecution[] = selected
    ? (limits?.recentExecutions ?? []).filter((e) => e.agentName === selected.name).slice(0, 5)
    : [];

  return (
    <div className="space-y-8">
      <PageHeader
        title="Organization Chart"
        description="Live reporting hierarchy from PostgreSQL showing Founder to CEO, executives, department heads, team leads, and AI employees with workload counts."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {missingCount > 0 && (
              <SecondaryButton onClick={() => void handleRepair()} disabled={repairing}>
                <Wrench className="w-3.5 h-3.5" />
                {repairing ? 'Repairing...' : `Restore ${missingCount} missing dept(s)`}
              </SecondaryButton>
            )}
            <SecondaryButton onClick={() => void load()}>
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </SecondaryButton>
          </div>
        }
      />

      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Top Chain: Founder -> CEO */}
      <div className="flex flex-col items-center space-y-4">
        <div className="w-full max-w-xs border border-indigo-500/50 rounded-lg bg-indigo-500/10 p-4 text-center">
          <div className="text-xs font-medium text-indigo-700 dark:text-indigo-300">Highest Authority</div>
          <div className="mt-1 text-base font-semibold text-slate-900 dark:text-white">Human Founder</div>
          <div className="text-xs text-slate-600 dark:text-slate-400">Approvals · Strategy · Governance</div>
        </div>

        <div className="h-6 w-px bg-slate-300 dark:bg-slate-700" />

        {ceo && (
          <button
            type="button"
            onClick={() => setSelected(ceo)}
            className="w-full max-w-sm border border-slate-300 dark:border-slate-700 hover:border-indigo-500 rounded-lg bg-white dark:bg-[#101624] p-4 text-center transition-colors"
          >
            <div className="text-xs font-mono text-slate-500">{ceo.employeeCode}</div>
            <div className="mt-0.5 text-base font-semibold text-slate-900 dark:text-slate-50">{ceo.name}</div>
            <div className="text-xs text-indigo-600 dark:text-indigo-400">{ceo.designation}</div>
            <div className="mt-2 flex items-center justify-center gap-3 text-xs">
              <StatusText status={ceo.status} />
              <span className="text-slate-400">·</span>
              <span className="font-mono tabular-nums text-slate-500">
                {agentTaskCounts(ceo.id).open} open / {agentTaskCounts(ceo.id).completed} done
              </span>
            </div>
          </button>
        )}
      </div>

      {/* Department Hierarchy Grid */}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5 pt-4 border-t border-slate-200 dark:border-slate-800">
        {departments.map((dept) => {
          const deptAgents = agents.filter((a) => a.departmentId === dept.id && a.tier !== 'ceo');
          const head =
            deptAgents.find((a) => a.id === dept.headAgentId) ??
            deptAgents.find((a) => a.tier === 'executive' || a.tier === 'head');
          const lead =
            deptAgents.find((a) => a.id === dept.teamLeadAgentId) ??
            deptAgents.find((a) => a.tier === 'lead');
          const staff = deptAgents.filter((a) => a.id !== head?.id && a.id !== lead?.id);
          const deptOpenTasks = tasks.filter(
            (t) => t.departmentId === dept.id && t.status !== 'completed' && t.status !== 'rejected',
          ).length;

          return (
            <div
              key={dept.id}
              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-3">
                <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{dept.name}</h3>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500">
                      {deptAgents.length} agents · {deptOpenTasks} open tasks
                    </div>
                  </div>
                  <span className="text-xs font-mono text-slate-500 shrink-0">{dept.code}</span>
                </div>

                {head && (
                  <button
                    type="button"
                    onClick={() => setSelected(head)}
                    className="w-full text-left p-2.5 rounded border border-slate-200 dark:border-slate-800 hover:border-indigo-500/60 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-indigo-600 dark:text-indigo-400">Department Head</span>
                      <StatusText status={head.status} />
                    </div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{head.name}</div>
                    <div className="text-xs text-slate-500">{head.designation}</div>
                  </button>
                )}

                {lead && (
                  <button
                    type="button"
                    onClick={() => setSelected(lead)}
                    className="w-full text-left p-2.5 rounded bg-slate-50 dark:bg-slate-900/60 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500">Team Lead</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {agentTaskCounts(lead.id).open} open
                      </span>
                    </div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{lead.name}</div>
                    <div className="text-xs text-slate-500">{lead.designation}</div>
                  </button>
                )}

                {staff.length > 0 && (
                  <div className="pt-1 space-y-1">
                    <div className="text-xs text-slate-500 pb-1">AI Employees ({staff.length})</div>
                    {staff.map((emp) => {
                      const c = agentTaskCounts(emp.id);
                      return (
                        <button
                          key={emp.id}
                          type="button"
                          onClick={() => setSelected(emp)}
                          className="w-full flex items-center justify-between gap-2 text-left px-2 py-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-900 text-xs transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-800 dark:text-slate-200 truncate">{emp.name}</div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {emp.designation.replace(/ Agent$/, '')}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                            {c.open > 0 ? `${c.open} open` : c.completed > 0 ? `${c.completed} done` : emp.status}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {deptAgents.length === 0 && (
                  <p className="text-xs text-slate-500 py-2">
                    {dept.isRecommended ? 'Recommended by CEO · Ready to staff' : 'No agents assigned yet.'}
                  </p>
                )}
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800/80 flex justify-end">
                <button
                  type="button"
                  disabled={generatingDeptId === dept.id || company.workflowStatus === 'paused'}
                  onClick={() => void handleGenerateOne(dept)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {generatingDeptId === dept.id ? 'Generating via Gemini...' : 'Add AI specialist'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.name ?? 'Agent Profile'} wide>
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 pb-3 border-b border-slate-200 dark:border-slate-800">
              <span className="font-mono">{selected.employeeCode}</span>
              <span>·</span>
              <span>{selected.designation}</span>
              <span>·</span>
              <span>{deptName(selected.departmentId)}</span>
              <span>·</span>
              <span>Reports to {managerName(selected.managerAgentId)}</span>
              <span>·</span>
              <StatusText status={selected.status} />
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1">Responsibilities</div>
                <p className="text-slate-800 dark:text-slate-200 text-xs leading-relaxed">{selected.responsibilities}</p>
              </div>
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1">Skills & Workload</div>
                <p className="text-slate-700 dark:text-slate-300 text-xs">{selected.skills.join(' · ') || 'General'}</p>
                <p className="mt-2 text-xs font-mono tabular-nums text-slate-500">
                  Tasks: {agentTaskCounts(selected.id).open} open · {agentTaskCounts(selected.id).completed} completed
                </p>
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1">Current status summary</div>
              <p className="text-slate-700 dark:text-slate-300 text-xs">{selected.currentTaskSummary || 'Available'}</p>
            </div>

            {selectedExecs.length > 0 && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">Recent Gemini executions</div>
                <div className="border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {selectedExecs.map((ex) => (
                    <div key={ex.id} className="px-3 py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono text-slate-700 dark:text-slate-300">{ex.workflowName}</div>
                        <div className="text-slate-500 truncate">{ex.outputSummary ?? ex.errorMessage ?? ex.inputSummary}</div>
                      </div>
                      <span className="font-mono tabular-nums text-slate-500 shrink-0">
                        {ex.durationMs != null ? `${(ex.durationMs / 1000).toFixed(1)}s` : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedComms.length > 0 && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">Recent communications</div>
                <div className="border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-200 dark:divide-slate-800 text-xs max-h-40 overflow-y-auto">
                  {selectedComms.map((comm) => (
                    <div key={comm.id} className="px-3 py-2 space-y-0.5">
                      <div className="flex items-center justify-between text-slate-500">
                        <span>{comm.senderName} → {comm.receiverLabel}</span>
                        <span className="font-mono tabular-nums">hop {comm.hopCount}</span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300 line-clamp-2">{comm.content}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1">Role system prompt</div>
              <pre className="whitespace-pre-wrap font-mono text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-3 text-slate-700 dark:text-slate-300 max-h-56 overflow-y-auto">
                {selected.systemPrompt}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
