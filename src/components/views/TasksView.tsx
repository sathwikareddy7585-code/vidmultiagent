import React, { useEffect, useState } from 'react';
import { Check, Play, Plus, ShieldCheck } from 'lucide-react';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { db } from '../../lib/firebase.ts';
import { createTask as fsCreateTask, listAgents, listDepartments, listProjects, stableNumericId, type FsTask } from '../../lib/firestore/index.ts';
import type { Agent, Company, Department, Task } from '../../types.ts';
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

const STATUS_TABS = ['all', 'pending', 'assigned', 'in_progress', 'under_review', 'blocked', 'completed', 'rejected'] as const;

export function TasksView({ company, refreshKey }: { company: Company; refreshKey: number }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [filter, setFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<number | null>(null);
  const [reviewingId, setReviewingId] = useState<number | null>(null);
  const [inspectTask, setInspectTask] = useState<Task | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deptId, setDeptId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [priority, setPriority] = useState<Task['priority']>('medium');
  const [dueDate, setDueDate] = useState('');

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;
  const [firestoreMode, setFirestoreMode] = useState(Boolean(fsCompanyId));

  const loadFromFirestore = async (targetFsId: string) => {
    const [fsAgents, fsDepts, fsProjects] = await Promise.all([
      listAgents(targetFsId, 100),
      listDepartments(targetFsId, 50),
      listProjects(targetFsId, 10),
    ]);
    const agentMap = new Map<string, number>();
    const deptMap = new Map<string, number>();
    for (const a of fsAgents) agentMap.set(a.id, stableNumericId(a.id));
    for (const d of fsDepts) deptMap.set(d.id, stableNumericId(d.id));
    const loadedTasks: Task[] = [];
    for (const p of fsProjects.slice(0, 5)) {
      const snap = await getDocs(query(collection(db, 'companies', targetFsId, 'projects', p.id, 'tasks'), limit(20)));
      for (const docSnap of snap.docs) {
        const t = docSnap.data() as FsTask;
        loadedTasks.push({
          id: stableNumericId(t.id),
          companyId: company.id,
          projectId: stableNumericId(p.id),
          departmentId: t.departmentId ? (deptMap.get(t.departmentId) ?? null) : null,
          assigneeAgentId: t.assigneeAgentId ? (agentMap.get(t.assigneeAgentId) ?? null) : null,
          reviewerAgentId: null,
          title: t.title,
          description: t.description || '',
          priority: t.priority,
          status: (t.status === 'cancelled' ? 'rejected' : t.status) as Task['status'],
          resultOutput: null,
          reviewNotes: null,
          dueDate: null,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    setTasks(loadedTasks);
    setAgents(
      fsAgents.map((a) => ({
        id: agentMap.get(a.id)!,
        companyId: company.id,
        departmentId: a.departmentId ? (deptMap.get(a.departmentId) ?? null) : null,
        employeeCode: a.employeeCode,
        name: a.name,
        designation: a.designation,
        tier: a.tier,
        managerAgentId: null,
        responsibilities: a.responsibilities || '',
        skills: a.skills || [],
        systemPrompt: a.systemPrompt || '',
        status: a.status === 'inactive' || a.status === 'busy' ? a.status : 'active',
        currentTaskSummary: a.currentTaskSummary || null,
        performanceHistory: [],
      })),
    );
    setDepartments(
      fsDepts.map((d) => ({
        id: deptMap.get(d.id)!,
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
      })),
    );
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
      const [tRes, aRes, dRes] = await Promise.all([
        apiJsonRequest<{ tasks?: Task[] }>(`/api/companies/${company.id}/tasks`),
        apiJsonRequest<{ agents?: Agent[] }>(`/api/companies/${company.id}/agents`),
        apiJsonRequest<{ departments?: Department[] }>(`/api/companies/${company.id}/departments`),
      ]);
      setTasks(tRes.data.tasks ?? []);
      setAgents(aRes.data.agents ?? []);
      setDepartments(dRes.data.departments ?? []);
      setFirestoreMode(false);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsCompanyId) {
        try {
          await loadFromFirestore(fsCompanyId);
          return;
        } catch (fsErr) {
          setError(fsErr instanceof Error ? fsErr.message : 'Unable to load tasks from Firestore.');
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Unable to load tasks.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId, refreshKey]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (firestoreMode && fsCompanyId) {
        const projects = await listProjects(fsCompanyId, 1);
        if (projects.length === 0) {
          setError('Create a product project in Product Development before adding tasks in Firestore mode.');
          return;
        }
        await fsCreateTask(fsCompanyId, projects[0].id, {
          title,
          description,
          priority,
        });
        setCreateOpen(false);
        setTitle('');
        setDescription('');
        await loadFromFirestore(fsCompanyId);
        return;
      }
      await apiJsonRequest(`/api/companies/${company.id}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          description,
          departmentId: deptId ? Number(deptId) : null,
          assigneeAgentId: assigneeId ? Number(assigneeId) : null,
          priority,
          dueDate,
        }),
      });
      setCreateOpen(false);
      setTitle('');
      setDescription('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create task.');
    }
  };

  const handleExecute = async (taskId: number) => {
    if (firestoreMode) {
      setError('Single-task Express execution is unavailable in serverless mode. Use Product Development → Phase 4 Execution Engine for real serverless AI steps.');
      return;
    }
    setRunningId(taskId);
    setError(null);
    try {
      const { data: json } = await apiJsonRequest<{ task: Task }>(
        `/api/companies/${company.id}/tasks/${taskId}/execute`,
        { method: 'POST' },
      );
      await load();
      setInspectTask(json.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to execute task');
    } finally {
      setRunningId(null);
    }
  };

  const handleReview = async (taskId: number) => {
    if (firestoreMode) {
      setError('Express Team Lead review endpoint is unavailable in serverless mode.');
      return;
    }
    setReviewingId(taskId);
    setError(null);
    try {
      const { data: json } = await apiJsonRequest<{ task: Task }>(
        `/api/companies/${company.id}/tasks/${taskId}/review`,
        { method: 'POST' },
      );
      await load();
      setInspectTask(json.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review task');
    } finally {
      setReviewingId(null);
    }
  };

  const updateStatus = async (taskId: number, status: Task['status']) => {
    if (firestoreMode) {
      setError('Status patching for Firestore tasks uses the Phase 4 workflow runner.');
      return;
    }
    try {
      await apiJsonRequest(`/api/companies/${company.id}/tasks/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await load();
      setInspectTask(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task status.');
    }
  };

  if (loading) return <LoadingRows count={5} />;

  const filtered = filter === 'all' ? tasks : tasks.filter((t) => t.status === filter);
  const agentName = (id: number | null) => agents.find((a) => a.id === id)?.name ?? 'Unassigned';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tasks & Workflows"
        description="Assign deliverables to AI agents, execute work via Gemini, and review outputs before marking complete."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New task
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Segmented filter tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg overflow-x-auto">
        {STATUS_TABS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 capitalize transition-colors ${
              filter === s
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {s.replace(/_/g, ' ')}
          </button>
        ))}
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 font-medium">Task</th>
                <th className="px-5 py-3 font-medium">Assignee</th>
                <th className="px-5 py-3 font-medium">Priority</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {filtered.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  <td className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => setInspectTask(t)}
                      className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-indigo-500"
                    >
                      {t.title}
                    </button>
                    <div className="text-xs text-slate-500 max-w-md truncate">{t.description}</div>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {agentName(t.assigneeAgentId)}
                  </td>
                  <td className="px-5 py-3 text-xs capitalize text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {t.priority}
                  </td>
                  <td className="px-5 py-3"><StatusText status={t.status} /></td>
                  <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      disabled={runningId === t.id || company.workflowStatus === 'paused'}
                      onClick={() => handleExecute(t.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                    >
                      <Play className="w-3 h-3" />
                      {runningId === t.id ? 'Running...' : 'Execute AI'}
                    </button>
                    {t.resultOutput && (
                      <button
                        type="button"
                        disabled={reviewingId === t.id || company.workflowStatus === 'paused'}
                        onClick={() => handleReview(t.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline disabled:opacity-50"
                      >
                        <ShieldCheck className="w-3 h-3" />
                        {reviewingId === t.id ? 'Reviewing...' : 'Team Lead Review'}
                      </button>
                    )}
                    {t.status !== 'completed' && (
                      <button
                        type="button"
                        onClick={() => updateStatus(t.id, 'completed')}
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                      >
                        <Check className="w-3 h-3" />
                        Approve
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={Boolean(inspectTask)} onClose={() => setInspectTask(null)} title={inspectTask?.title ?? 'Task'} wide>
        {inspectTask && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap gap-3 text-xs text-slate-500">
              <span>Assignee: {agentName(inspectTask.assigneeAgentId)}</span>
              <span>·</span>
              <StatusText status={inspectTask.status} />
              <span>·</span>
              <span className="capitalize">{inspectTask.priority} priority</span>
            </div>
            <p className="text-slate-700 dark:text-slate-300">{inspectTask.description}</p>
            {inspectTask.resultOutput && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">AI agent deliverable</div>
                <pre className="whitespace-pre-wrap font-sans text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-4 text-slate-800 dark:text-slate-200 max-h-80 overflow-y-auto">
                  {inspectTask.resultOutput}
                </pre>
              </div>
            )}
            {inspectTask.reviewNotes && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">Team Lead review notes</div>
                <pre className="whitespace-pre-wrap font-sans text-xs bg-sky-500/5 border border-sky-500/30 rounded p-4 text-slate-800 dark:text-slate-200 max-h-56 overflow-y-auto">
                  {inspectTask.reviewNotes}
                </pre>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              {inspectTask.resultOutput && (
                <SecondaryButton
                  disabled={reviewingId === inspectTask.id || company.workflowStatus === 'paused'}
                  onClick={() => handleReview(inspectTask.id)}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {reviewingId === inspectTask.id ? 'Reviewing...' : 'Run Team Lead Review'}
                </SecondaryButton>
              )}
              <SecondaryButton onClick={() => updateStatus(inspectTask.id, 'rejected')}>Reject</SecondaryButton>
              <PrimaryButton onClick={() => updateStatus(inspectTask.id, 'completed')}>Approve & complete</PrimaryButton>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Task">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel>Title</FieldLabel>
            <input required className={inputClassName} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Instructions</FieldLabel>
            <textarea required rows={3} className={inputClassName} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Department</FieldLabel>
              <select className={inputClassName} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">Unassigned</option>
                {departments.map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
              </select>
            </div>
            <div>
              <FieldLabel>Assignee agent</FieldLabel>
              <select className={inputClassName} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">Auto-assign CEO</option>
                {agents.map((a) => <option key={a.id} value={String(a.id)}>{a.name} ({a.designation.replace(/ Agent$/, '')})</option>)}
              </select>
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Priority</FieldLabel>
              <select className={inputClassName} value={priority} onChange={(e) => setPriority(e.target.value as Task['priority'])}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div>
              <FieldLabel>Due date</FieldLabel>
              <input type="date" className={inputClassName} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create task</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
