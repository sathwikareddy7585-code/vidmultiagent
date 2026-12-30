import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, HrRecord } from '../../types.ts';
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

export function HrView({ company }: { company: Company }) {
  const [records, setRecords] = useState<HrRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const [recordType, setRecordType] = useState('recruitment');
  const [title, setTitle] = useState('');
  const [candidateOrAgentName, setCandidateOrAgentName] = useState('');
  const [targetRole, setTargetRole] = useState('');
  const [summary, setSummary] = useState('');

  const [error, setError] = useState<string | null>(null);
  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const load = async () => {
    setLoading(true);
    setError(null);
    if (fsCompanyId) {
      setRecords([]);
      setLoading(false);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ records?: HrRecord[] }>(`/api/companies/${company.id}/hr`);
      setRecords(json.records ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load HR records.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fsCompanyId) {
      setError('HR record persistence requires the Express backend in this version.');
      return;
    }
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/hr`, {
        method: 'POST',
        body: JSON.stringify({ recordType, title, candidateOrAgentName, targetRole, summary, stage: 'planned' }),
      });
      setCreateOpen(false);
      setTitle('');
      setCandidateOrAgentName('');
      setTargetRole('');
      setSummary('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create HR record.');
    }
  };

  if (loading) return <LoadingRows count={4} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Human Resources"
        description="Virtual AI workforce staffing plans, recruitment simulations, onboarding checklists, and performance reviews. All agents are virtual software roles, not human employees."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New HR record
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="px-5 py-3 font-medium">Title</th>
              <th className="px-5 py-3 font-medium">Type</th>
              <th className="px-5 py-3 font-medium">Agent / Group</th>
              <th className="px-5 py-3 font-medium">Target role</th>
              <th className="px-5 py-3 font-medium">Stage</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
            {records.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                <td className="px-5 py-3">
                  <div className="font-medium text-slate-900 dark:text-slate-100">{r.title}</div>
                  {r.summary && <div className="text-xs text-slate-500 max-w-md truncate">{r.summary}</div>}
                </td>
                <td className="px-5 py-3 text-xs capitalize text-slate-600 dark:text-slate-400">
                  {r.recordType.replace(/_/g, ' ')}
                </td>
                <td className="px-5 py-3 text-xs text-slate-700 dark:text-slate-300">{r.candidateOrAgentName}</td>
                <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400">{r.targetRole}</td>
                <td className="px-5 py-3"><StatusText status={r.stage} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create HR Record">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel>Record type</FieldLabel>
            <select className={inputClassName} value={recordType} onChange={(e) => setRecordType(e.target.value)}>
              <option value="staffing_plan">Staffing Plan</option>
              <option value="recruitment">Recruitment Simulation</option>
              <option value="onboarding">Onboarding</option>
              <option value="performance_review">Performance Review</option>
            </select>
          </div>
          <div>
            <FieldLabel>Title</FieldLabel>
            <input required className={inputClassName} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Candidate or agent name</FieldLabel>
              <input required className={inputClassName} value={candidateOrAgentName} onChange={(e) => setCandidateOrAgentName(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Target role</FieldLabel>
              <input required className={inputClassName} value={targetRole} onChange={(e) => setTargetRole(e.target.value)} />
            </div>
          </div>
          <div>
            <FieldLabel>Notes / summary</FieldLabel>
            <textarea rows={3} className={inputClassName} value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Save record</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
