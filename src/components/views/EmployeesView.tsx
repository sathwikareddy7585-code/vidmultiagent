import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { listAgents, listDepartments, stableNumericId, updateAgentStatus } from '../../lib/firestore/index.ts';
import type { Agent, Company, Department } from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

function getFsId(company: Company): string | null {
  const id = (company as Company & { firestoreId?: string }).firestoreId;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

export function EmployeesView({ company }: { company: Company }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [agentFsIdMap, setAgentFsIdMap] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [createOpen, setCreateOpen] = useState(false);

  const [name, setName] = useState('');
  const [designation, setDesignation] = useState('');
  const [deptId, setDeptId] = useState<string>('');
  const [tier, setTier] = useState<Agent['tier']>('employee');
  const [responsibilities, setResponsibilities] = useState('');
  const [skillsText, setSkillsText] = useState('');

  const loadFromFirestore = async (fsId: string) => {
    const [fsAgents, fsDepts] = await Promise.all([listAgents(fsId, 100), listDepartments(fsId, 50)]);
    const idMap: Record<number, string> = {};
    setAgents(
      fsAgents.map((a) => {
        const nid = stableNumericId(a.id);
        idMap[nid] = a.id;
        return {
          id: nid,
          companyId: company.id,
          departmentId: a.departmentId ? stableNumericId(a.departmentId) : null,
          employeeCode: a.employeeCode,
          name: a.name,
          designation: a.designation,
          tier: a.tier,
          managerAgentId: a.managerAgentId ? stableNumericId(a.managerAgentId) : null,
          responsibilities: a.responsibilities || '',
          skills: a.skills || [],
          systemPrompt: a.systemPrompt || '',
          status: a.status,
          currentTaskSummary: a.currentTaskSummary || null,
          performanceHistory: [],
        };
      }),
    );
    setAgentFsIdMap(idMap);
    setDepartments(
      fsDepts.map((d) => ({
        id: stableNumericId(d.id),
        companyId: company.id,
        name: d.name,
        slug: d.slug,
        code: d.code,
        description: d.description || '',
        objectives: d.objectives || '',
        headAgentId: d.headAgentId ? stableNumericId(d.headAgentId) : null,
        teamLeadAgentId: d.teamLeadAgentId ? stableNumericId(d.teamLeadAgentId) : null,
        budgetAllocated: String(Number(d.budgetAllocated) || 0),
        isRecommended: false,
        kpiSummary: d.kpiSummary || null,
      })),
    );
  };

  const load = async () => {
    setLoading(true);
    const fsId = getFsId(company);
    try {
      if (fsId) {
        await loadFromFirestore(fsId);
        return;
      }
      const [aRes, dRes] = await Promise.all([
        apiJsonRequest<{ agents?: Agent[] }>(`/api/companies/${company.id}/agents`),
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
      ]);
      setAgents(aRes.data.agents ?? []);
      setDepartments(dRes.data.departments ?? []);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsId) {
        await loadFromFirestore(fsId);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id]);

  const toggleStatus = async (agent: Agent) => {
    const next = agent.status === 'inactive' ? 'active' : 'inactive';
    const fsId = getFsId(company);
    if (fsId && agentFsIdMap[agent.id]) {
      await updateAgentStatus(fsId, agentFsIdMap[agent.id], next);
      await load();
      return;
    }
    try {
      await apiJsonRequest(`/api/companies/${company.id}/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      await load();
    } catch {
      // handled cleanly without JSON crash
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiJsonRequest(`/api/companies/${company.id}/agents`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          designation,
          departmentId: deptId ? Number(deptId) : null,
          tier,
          responsibilities,
          skills: skillsText.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      setCreateOpen(false);
      setName('');
      setDesignation('');
      setResponsibilities('');
      setSkillsText('');
      await load();
    } catch {
      setCreateOpen(false);
    }
  };

  if (loading) return <LoadingRows count={6} />;

  const filtered = agents.filter((a) => {
    if (deptFilter !== 'all' && String(a.departmentId) !== deptFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      a.name.toLowerCase().includes(q) ||
      a.designation.toLowerCase().includes(q) ||
      a.employeeCode.toLowerCase().includes(q)
    );
  });

  const deptLabel = (id: number | null) => departments.find((d) => d.id === id)?.name ?? 'Executive';

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Employees"
        description={`${agents.length} virtual AI agents across all tiers. Activate, deactivate, or onboard specialized roles.`}
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            Add AI employee
          </PrimaryButton>
        }
      />

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className={`${inputClassName} pl-9`}
            placeholder="Search by name, role, or employee code..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          className={`${inputClassName} sm:w-60`}
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
        >
          <option value="all">All departments</option>
          {departments.map((d) => (
            <option key={d.id} value={String(d.id)}>{d.name}</option>
          ))}
        </select>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 font-medium">Code</th>
                <th className="px-5 py-3 font-medium">Agent</th>
                <th className="px-5 py-3 font-medium">Department</th>
                <th className="px-5 py-3 font-medium">Tier</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {filtered.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  <td className="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">{a.employeeCode}</td>
                  <td className="px-5 py-2.5">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{a.name}</div>
                    <div className="text-xs text-slate-500">{a.designation}</div>
                  </td>
                  <td className="px-5 py-2.5 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {deptLabel(a.departmentId)}
                  </td>
                  <td className="px-5 py-2.5 text-xs text-slate-600 dark:text-slate-400 capitalize whitespace-nowrap">
                    {a.tier}
                  </td>
                  <td className="px-5 py-2.5"><StatusText status={a.status} /></td>
                  <td className="px-5 py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleStatus(a)}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {a.status === 'inactive' ? 'Activate' : 'Deactivate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Onboard AI Employee">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Name</FieldLabel>
              <input required className={inputClassName} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g., Mira Lin" />
            </div>
            <div>
              <FieldLabel>Designation</FieldLabel>
              <input required className={inputClassName} value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="e.g., Compliance Analyst Agent" />
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Department</FieldLabel>
              <select className={inputClassName} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">Executive</option>
                {departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>{d.name}</option>
                ))}
              </select>
            </div>
            <div>
              <FieldLabel>Role tier</FieldLabel>
              <select className={inputClassName} value={tier} onChange={(e) => setTier(e.target.value as Agent['tier'])}>
                <option value="employee">AI Employee</option>
                <option value="lead">Team Lead</option>
                <option value="head">Department Head</option>
                <option value="executive">Executive</option>
              </select>
            </div>
          </div>
          <div>
            <FieldLabel>Responsibilities</FieldLabel>
            <textarea required rows={3} className={inputClassName} value={responsibilities} onChange={(e) => setResponsibilities(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Skills (comma-separated)</FieldLabel>
            <input className={inputClassName} value={skillsText} onChange={(e) => setSkillsText(e.target.value)} placeholder="Policy Review, Risk Analysis, Documentation" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Add agent</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
