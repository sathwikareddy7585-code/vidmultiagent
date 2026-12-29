import { useEffect, useState } from 'react';
import { authFetch } from '../../lib/firebase.ts';
import type { Agent, Company, Department } from '../../types.ts';
import { LoadingRows, Modal, PageHeader, StatusText } from '../ui.tsx';

export function OrgChartView({ company }: { company: Company }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Agent | null>(null);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      const [aRes, dRes] = await Promise.all([
        authFetch(`/api/companies/${company.id}/agents`),
        authFetch(`/api/companies/${company.id}/departments`),
      ]);
      const [aJson, dJson] = await Promise.all([aRes.json(), dRes.json()]);
      if (aRes.ok) setAgents(aJson.agents ?? []);
      if (dRes.ok) setDepartments(dJson.departments ?? []);
      setLoading(false);
    };
    void load();
  }, [company.id]);

  if (loading) return <LoadingRows count={6} />;

  const ceo = agents.find((a) => a.tier === 'ceo');
  const deptName = (id: number | null) => departments.find((d) => d.id === id)?.name ?? 'Executive';
  const managerName = (id: number | null) => {
    if (!id) return 'Human Founder';
    return agents.find((a) => a.id === id)?.name ?? 'CEO';
  };

  return (
    <div className="space-y-8">
      <PageHeader
        title="Organization Chart"
        description="Reporting hierarchy from Founder to CEO, executive leadership, department heads, team leads, and AI employees. Click any role to inspect details."
      />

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
            <div className="mt-2"><StatusText status={ceo.status} /></div>
          </button>
        )}
      </div>

      {/* Department Hierarchy Grid */}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5 pt-4 border-t border-slate-200 dark:border-slate-800">
        {departments.map((dept) => {
          const deptAgents = agents.filter((a) => a.departmentId === dept.id && a.tier !== 'ceo');
          const head = deptAgents.find((a) => a.id === dept.headAgentId) ?? deptAgents.find((a) => a.tier === 'executive' || a.tier === 'head');
          const lead = deptAgents.find((a) => a.id === dept.teamLeadAgentId) ?? deptAgents.find((a) => a.tier === 'lead');
          const staff = deptAgents.filter((a) => a.id !== head?.id && a.id !== lead?.id);

          return (
            <div key={dept.id} className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-3">
              <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{dept.name}</h3>
                <span className="text-xs font-mono text-slate-500">{dept.code}</span>
              </div>

              {head && (
                <button
                  type="button"
                  onClick={() => setSelected(head)}
                  className="w-full text-left p-2.5 rounded border border-slate-200 dark:border-slate-800 hover:border-indigo-500/60 transition-colors"
                >
                  <div className="text-xs text-indigo-600 dark:text-indigo-400">Department Head</div>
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
                  <div className="text-xs text-slate-500">Team Lead</div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{lead.name}</div>
                  <div className="text-xs text-slate-500">{lead.designation}</div>
                </button>
              )}

              {staff.length > 0 && (
                <div className="pt-1 space-y-1">
                  <div className="text-xs text-slate-500 pb-1">AI Employees ({staff.length})</div>
                  {staff.map((emp) => (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => setSelected(emp)}
                      className="w-full flex items-center justify-between text-left px-2 py-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-900 text-xs transition-colors"
                    >
                      <span className="text-slate-800 dark:text-slate-200 truncate">{emp.name}</span>
                      <span className="text-slate-500 truncate ml-2 max-w-[55%]">{emp.designation.replace(/ Agent$/, '')}</span>
                    </button>
                  ))}
                </div>
              )}

              {deptAgents.length === 0 && (
                <p className="text-xs text-slate-500 py-2">
                  {dept.isRecommended ? 'Recommended by CEO · Ready to staff' : 'No agents assigned yet.'}
                </p>
              )}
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

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1">Responsibilities</div>
              <p className="text-slate-800 dark:text-slate-200 leading-relaxed">{selected.responsibilities}</p>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1">Skills</div>
              <p className="text-slate-700 dark:text-slate-300">{selected.skills.join(' · ') || 'General'}</p>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1">Current status summary</div>
              <p className="text-slate-700 dark:text-slate-300">{selected.currentTaskSummary || 'Available'}</p>
            </div>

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
