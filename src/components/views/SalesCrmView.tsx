import React, { useEffect, useState } from 'react';
import { Mail, Plus } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, SalesLead } from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  MetricBlock,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  inputClassName,
} from '../ui.tsx';

const STAGES = ['new_lead', 'qualified', 'contacted', 'interested', 'proposal_sent', 'negotiation', 'won', 'lost'] as const;

export function SalesCrmView({ company }: { company: Company }) {
  const [leads, setLeads] = useState<SalesLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selected, setSelected] = useState<SalesLead | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [contactName, setContactName] = useState('');
  const [organization, setOrganization] = useState('');
  const [email, setEmail] = useState('');
  const [estimatedValue, setEstimatedValue] = useState('25000');

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const load = async () => {
    setLoading(true);
    setError(null);
    if (fsCompanyId) {
      setLeads([]);
      setLoading(false);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ leads?: SalesLead[] }>(`/api/companies/${company.id}/sales`);
      setLeads(json.leads ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load sales leads.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId]);

  const handleStageChange = async (leadId: number, stage: string) => {
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/sales/${leadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ stage }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update lead stage.');
    }
  };

  const handleDraftOutreach = async (leadId: number) => {
    setBusyId(leadId);
    setError(null);
    try {
      const { data: json } = await apiJsonRequest<{ lead: SalesLead }>(
        `/api/companies/${company.id}/sales/${leadId}/draft-outreach`,
        { method: 'POST' },
      );
      await load();
      setSelected(json.lead);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to draft outreach');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fsCompanyId) {
      setError('Sales CRM persistence requires the Express backend in this version.');
      return;
    }
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/sales`, {
        method: 'POST',
        body: JSON.stringify({
          contactName,
          organization,
          email,
          estimatedValue: Number(estimatedValue) || 0,
        }),
      });
      setCreateOpen(false);
      setContactName('');
      setOrganization('');
      setEmail('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create sales lead.');
    }
  };

  if (loading) return <LoadingRows count={5} />;

  const totalPipeline = leads.reduce((sum, l) => sum + Number(l.estimatedValue ?? 0), 0);
  const weightedForecast = leads.reduce(
    (sum, l) => sum + Number(l.estimatedValue ?? 0) * ((l.leadScore ?? 50) / 100),
    0,
  );
  const avgScore = leads.length
    ? Math.round(leads.reduce((s, l) => s + (l.leadScore ?? 50), 0) / leads.length)
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sales CRM"
        description="Lead pipeline, scoring, and outreach drafts. No external emails are sent without explicit Founder approval."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            Add lead
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <MetricBlock label="Pipeline value" value={`$${totalPipeline.toLocaleString()}`} context="Includes labeled demo records" />
        <MetricBlock label="Weighted forecast" value={`$${Math.round(weightedForecast).toLocaleString()}`} context="Estimated by lead score" />
        <MetricBlock label="Average lead score" value={avgScore} context={`${leads.length} tracked accounts`} />
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="px-5 py-3 font-medium">Organization</th>
                <th className="px-5 py-3 font-medium">Contact</th>
                <th className="px-5 py-3 font-medium">Stage</th>
                <th className="px-5 py-3 font-medium text-right">Score</th>
                <th className="px-5 py-3 font-medium text-right">Est. value</th>
                <th className="px-5 py-3 font-medium text-right">Outreach</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {leads.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  <td className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => setSelected(l)}
                      className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-indigo-500"
                    >
                      {l.organization}
                    </button>
                    <div className="text-xs text-slate-500">
                      {l.isDemo ? 'Demo lead' : 'Added by Founder'} · {l.ownerAgentName}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-700 dark:text-slate-300">{l.contactName}</td>
                  <td className="px-5 py-3">
                    <select
                      value={l.stage}
                      onChange={(e) => handleStageChange(l.id, e.target.value)}
                      className="rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-xs capitalize text-slate-800 dark:text-slate-200"
                    >
                      {STAGES.map((st) => (
                        <option key={st} value={st} className="bg-slate-900 text-slate-100">
                          {st.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                    {l.leadScore ?? 50}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    ${Number(l.estimatedValue ?? 0).toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      disabled={busyId === l.id || company.workflowStatus === 'paused'}
                      onClick={() => handleDraftOutreach(l.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      {busyId === l.id ? 'Drafting...' : 'Draft AI outreach'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.organization ?? 'Lead'} wide>
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="text-xs text-slate-500">
              {selected.contactName} · {selected.email || 'No email'} · {selected.isDemo ? 'Demo record' : 'Founder record'} · Score {selected.leadScore ?? 50}
            </div>
            {selected.notes && <p className="text-slate-700 dark:text-slate-300">{selected.notes}</p>}
            {selected.outreachDraft && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">
                  Outreach draft (submitted for Founder approval — not sent)
                </div>
                <pre className="whitespace-pre-wrap font-sans text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-4 text-slate-800 dark:text-slate-200">
                  {selected.outreachDraft}
                </pre>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add Sales Lead">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Organization</FieldLabel>
              <input required className={inputClassName} value={organization} onChange={(e) => setOrganization(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Contact name</FieldLabel>
              <input required className={inputClassName} value={contactName} onChange={(e) => setContactName(e.target.value)} />
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Email</FieldLabel>
              <input className={inputClassName} value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Estimated value (USD)</FieldLabel>
              <input type="number" min={0} className={inputClassName} value={estimatedValue} onChange={(e) => setEstimatedValue(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Add lead</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
