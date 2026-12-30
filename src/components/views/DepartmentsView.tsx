import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { listAgents, listDepartments, stableNumericId } from '../../lib/firestore/index.ts';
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

function getFsId(company: Company): string | null {
  const id = (company as Company & { firestoreId?: string }).firestoreId;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

export function DepartmentsView({ company }: { company: Company }) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [objectives, setObjectives] = useState('');
  const [budget, setBudget] = useState('25000');

  const loadFromFirestore = async (fsId: string) => {
    const [fsDepts, fsAgents] = await Promise.all([listDepartments(fsId, 50), listAgents(fsId, 100)]);
    const mappedAgents: Agent[] = fsAgents.map((a) => ({
      id: stableNumericId(a.id),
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
    }));
    const mappedDepts: Department[] = fsDepts.map((d) => ({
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
    }));
    setDepartments(mappedDepts);
    setAgents(mappedAgents);
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    const fsId = getFsId(company);
    try {
      if (fsId) {
        await loadFromFirestore(fsId);
        return;
      }
      const [dRes, aRes] = await Promise.all([
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
        apiJsonRequest<{ agents?: Agent[] }>(`/api/companies/${company.id}/agents`),
      ]);
      setDepartments(dRes.data.departments ?? []);
      setAgents(aRes.data.agents ?? []);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsId) {
        await loadFromFirestore(fsId);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load departments.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/departments`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          code,
          description,
          objectives,
          budgetAllocated: Number(budget) || 0,
        }),
      });
      setModalOpen(false);
      setName('');
      setCode('');
      setDescription('');
      setObjectives('');
      await load();
    } catch (err) {
      setError(
        shouldFallbackToFirestoreClient(err)
          ? 'Custom department creation runs via the Express backend. Core 11 departments are already synced in Firestore.'
          : err instanceof Error
            ? err.message
            : 'Unable to create department.',
      );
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

      {error && (
        <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
          {error}
        </div>
      )}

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
