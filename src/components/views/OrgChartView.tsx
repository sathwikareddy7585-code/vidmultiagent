import { useEffect, useState } from 'react';
import { RefreshCw, UserPlus, Wrench } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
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

  const load = async () => {
    setLoading(true);
    try {
      const [aRes, dRes, tRes, cRes, lRes] = await Promise.all([
        authFetch(`/api/companies/${company.id}/agents`),
        authFetch(`/api/companies/${company.id}/departments`),
        authFetch(`/api/companies/${company.id}/tasks`),
        authFetch(`/api/companies/${company.id}/communications`),
        authFetch(`/api/companies/${company.id}/workflows/limits`),
      ]);
      const [aJson, dJson, tJson, cJson, lJson] = await Promise.all([
        aRes.json(),
        dRes.json(),
        tRes.json(),
        cRes.json(),
        lRes.json(),
      ]);
      if (aRes.ok) setAgents(aJson.agents ?? []);
      if (dRes.ok) setDepartments(dJson.departments ?? []);
      if (tRes.ok) setTasks(tJson.tasks ?? []);
      if (cRes.ok) setCommunications(cJson.communications ?? []);
      if (lRes.ok) setLimits(lJson as WorkflowLimitsSnapshot);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, refreshKey]);

  const handleGenerateOne = async (dept: Department) => {
    setGeneratingDeptId(dept.id);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/agents/generate-team`, {
        method: 'POST',
        body: JSON.stringify({ departmentId: dept.id, count: 1 }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to generate AI specialist');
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
    setRepairing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/repair-departments`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Department repair failed');
      const addedDepts = (json.addedDepartments as string[] | undefined)?.length ?? 0;
      const addedAgents = (json.addedAgents as string[] | undefined)?.length ?? 0;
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
