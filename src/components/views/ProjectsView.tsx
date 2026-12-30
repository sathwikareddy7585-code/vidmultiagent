import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { createProject, listDepartments, listProjects, stableNumericId } from '../../lib/firestore/index.ts';
import type { Company, Department, Project } from '../../types.ts';
import {
  EmptyState,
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

export function ProjectsView({ company }: { company: Company }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [deptFsIdMap, setDeptFsIdMap] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [deptId, setDeptId] = useState('');
  const [priority, setPriority] = useState('high');
  const [targetDate, setTargetDate] = useState('');

  const loadFromFirestore = async (fsId: string) => {
    const [fsProjects, fsDepts] = await Promise.all([listProjects(fsId, 50), listDepartments(fsId, 50)]);
    const dMap: Record<number, string> = {};
    setDepartments(
      fsDepts.map((d) => {
        const nid = stableNumericId(d.id);
        dMap[nid] = d.id;
        return {
          id: nid,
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
        };
      }),
    );
    setDeptFsIdMap(dMap);
    setProjects(
      fsProjects.map((p) => ({
        id: stableNumericId(p.id),
        companyId: company.id,
        departmentId: p.departmentId ? stableNumericId(p.departmentId) : null,
        ownerAgentId: null,
        name: p.name,
        description: p.description || '',
        status: p.status,
        priority: p.priority,
        progress: p.progress,
        targetDate: null,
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
      const [pRes, dRes] = await Promise.all([
        apiJsonRequest<{ projects?: Project[] }>(`/api/companies/${company.id}/projects`),
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
      ]);
      setProjects(pRes.data.projects ?? []);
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const fsId = getFsId(company);
    if (fsId) {
      const mappedDept = deptId ? deptFsIdMap[Number(deptId)] : undefined;
      await createProject(fsId, {
        name: name.trim(),
        description: description.trim(),
        departmentId: mappedDept,
        priority: (priority as 'low' | 'medium' | 'high' | 'critical') || 'high',
      });
      setCreateOpen(false);
      setName('');
      setDescription('');
      await load();
      return;
    }
    try {
      await apiJsonRequest(`/api/companies/${company.id}/projects`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          departmentId: deptId ? Number(deptId) : null,
          priority,
          targetDate,
        }),
      });
      setCreateOpen(false);
      setName('');
      setDescription('');
      await load();
    } catch {
      setCreateOpen(false);
    }
  };

  if (loading) return <LoadingRows count={4} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Cross-functional initiatives owned by executive department leads."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New project
          </PrimaryButton>
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          title="No projects created"
          description="Create your first company project to organize tasks and product artifacts."
          action={<PrimaryButton onClick={() => setCreateOpen(true)}>Create project</PrimaryButton>}
        />
      ) : (
        <div className="grid md:grid-cols-2 gap-5">
          {projects.map((p) => {
            const dept = departments.find((d) => d.id === p.departmentId)?.name ?? 'Company-Wide';
            return (
              <div key={p.id} className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs text-slate-500">{dept} · {p.priority} priority</div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">{p.name}</h3>
                  </div>
                  <StatusText status={p.status} />
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{p.description}</p>
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Progress</span>
                    <span className="font-mono tabular-nums">{p.progress}%{p.targetDate ? ` · Target ${p.targetDate}` : ''}</span>
                  </div>
                  <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-indigo-500" style={{ width: `${Math.min(100, Math.max(0, p.progress))}%` }} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Project">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel>Project name</FieldLabel>
            <input required className={inputClassName} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Description</FieldLabel>
            <textarea required rows={3} className={inputClassName} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Owning department</FieldLabel>
              <select className={inputClassName} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">Company-wide</option>
                {departments.map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
              </select>
            </div>
            <div>
              <FieldLabel>Target date</FieldLabel>
              <input type="date" className={inputClassName} value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create project</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
