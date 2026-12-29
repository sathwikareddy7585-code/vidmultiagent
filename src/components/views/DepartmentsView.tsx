import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { Agent, Company, Department } from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  inputClassName,
} from '../ui.tsx';

export function DepartmentsView({ company }: { company: Company }) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [objectives, setObjectives] = useState('');
  const [budget, setBudget] = useState('25000');

  const load = async () => {
    setLoading(true);
    const [dRes, aRes] = await Promise.all([
      authFetch(`/api/companies/${company.id}/departments`),
      authFetch(`/api/companies/${company.id}/agents`),
    ]);
    const [dJson, aJson] = await Promise.all([dRes.json(), aRes.json()]);
    if (dRes.ok) setDepartments(dJson.departments ?? []);
    if (aRes.ok) setAgents(aJson.agents ?? []);
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, [company.id]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch(`/api/companies/${company.id}/departments`, {
      method: 'POST',
      body: JSON.stringify({
        name,
        code,
        description,
        objectives,
        budgetAllocated: Number(budget) || 0,
      }),
    });
    if (res.ok) {
      setModalOpen(false);
      setName('');
      setCode('');
      setDescription('');
      setObjectives('');
      await load();
    }
  };

  if (loading) return <LoadingRows count={6} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Departments"
        description={`${departments.length} departments established across executive management, engineering, revenue, operations, and specialized functions.`}
        actions={
          <PrimaryButton onClick={() => setModalOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New department
          </PrimaryButton>
        }
      />

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 font-medium">Department</th>
                <th className="px-5 py-3 font-medium">Head</th>
                <th className="px-5 py-3 font-medium">Team Lead</th>
                <th className="px-5 py-3 font-medium text-right">Agents</th>
                <th className="px-5 py-3 font-medium text-right">Simulated budget</th>
                <th className="px-5 py-3 font-medium">KPI focus</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {departments.map((d) => {
                const head = agents.find((a) => a.id === d.headAgentId);
                const lead = agents.find((a) => a.id === d.teamLeadAgentId);
                const count = agents.filter((a) => a.departmentId === d.id).length;
                return (
                  <tr key={d.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                    <td className="px-5 py-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {d.name}
                        {d.isRecommended && (
                          <span className="ml-2 text-xs text-indigo-600 dark:text-indigo-400">· CEO recommended</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 max-w-sm truncate">{d.description}</div>
                    </td>
                    <td className="px-5 py-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {head ? head.name : 'Unassigned'}
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {lead ? lead.name : 'Unassigned'}
                    </td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {count}
                    </td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      ${Number(d.budgetAllocated ?? 0).toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400 max-w-xs truncate">
                      {d.kpiSummary || d.objectives}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Create Department">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <FieldLabel>Department name</FieldLabel>
              <input required className={inputClassName} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Code</FieldLabel>
              <input required maxLength={6} className={inputClassName} value={code} onChange={(e) => setCode(e.target.value)} placeholder="LEGAL" />
            </div>
          </div>
          <div>
            <FieldLabel>Description</FieldLabel>
            <textarea required rows={2} className={inputClassName} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Objectives</FieldLabel>
            <input className={inputClassName} value={objectives} onChange={(e) => setObjectives(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Simulated budget allocation (USD)</FieldLabel>
            <input type="number" min={0} className={inputClassName} value={budget} onChange={(e) => setBudget(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setModalOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create department</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
