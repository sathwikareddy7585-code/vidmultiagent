import React, { useEffect, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, SupportTicket } from '../../types.ts';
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

export function SupportView({ company }: { company: Company }) {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selected, setSelected] = useState<SupportTicket | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('medium');

  const [error, setError] = useState<string | null>(null);
  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const load = async () => {
    setLoading(true);
    setError(null);
    if (fsCompanyId) {
      setTickets([]);
      setLoading(false);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ tickets?: SupportTicket[] }>(`/api/companies/${company.id}/support`);
      setTickets(json.tickets ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load support tickets.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId]);

  const handleDraft = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      const { data: json } = await apiJsonRequest<{ ticket: SupportTicket }>(
        `/api/companies/${company.id}/support/${id}/draft`,
        { method: 'POST' },
      );
      await load();
      setSelected(json.ticket);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to draft support reply.');
    } finally {
      setBusyId(null);
    }
  };

  const handleStatus = async (id: number, status: SupportTicket['status']) => {
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/support/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await load();
      setSelected(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update ticket status.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fsCompanyId) {
      setError('Support ticket persistence requires the Express backend in this version.');
      return;
    }
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/support`, {
        method: 'POST',
        body: JSON.stringify({ customerName, customerEmail, subject, description, priority }),
      });
      setCreateOpen(false);
      setCustomerName('');
      setCustomerEmail('');
      setSubject('');
      setDescription('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create support ticket.');
    }
  };

  if (loading) return <LoadingRows count={4} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Customer Support"
        description="Support ticket queue powered by approved Knowledge Base retrieval. Draft replies are reviewed before external delivery."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New ticket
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
              <th className="px-5 py-3 font-medium">Subject</th>
              <th className="px-5 py-3 font-medium">Customer</th>
              <th className="px-5 py-3 font-medium">Priority</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
            {tickets.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                <td className="px-5 py-3">
                  <button
                    type="button"
                    onClick={() => setSelected(t)}
                    className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-indigo-500"
                  >
                    {t.subject}
                  </button>
                  <div className="text-xs text-slate-500 max-w-md truncate">{t.description}</div>
                </td>
                <td className="px-5 py-3 text-xs text-slate-700 dark:text-slate-300">{t.customerName}</td>
                <td className="px-5 py-3 text-xs capitalize text-slate-600 dark:text-slate-400">{t.priority}</td>
                <td className="px-5 py-3"><StatusText status={t.status} /></td>
                <td className="px-5 py-3 text-right whitespace-nowrap">
                  <button
                    type="button"
                    disabled={busyId === t.id || company.workflowStatus === 'paused'}
                    onClick={() => handleDraft(t.id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {busyId === t.id ? 'Drafting...' : 'Draft AI reply'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.subject ?? 'Ticket'} wide>
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="text-xs text-slate-500">
              {selected.customerName} · {selected.category} · <StatusText status={selected.status} />
            </div>
            <p className="text-slate-700 dark:text-slate-300">{selected.description}</p>
            {selected.aiDraftResponse && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">AI-drafted reply (grounded in company policy)</div>
                <pre className="whitespace-pre-wrap font-sans text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-4 text-slate-800 dark:text-slate-200">
                  {selected.aiDraftResponse}
                </pre>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <SecondaryButton onClick={() => handleStatus(selected.id, 'escalated')}>Escalate</SecondaryButton>
              <PrimaryButton onClick={() => handleStatus(selected.id, 'resolved')}>Mark resolved</PrimaryButton>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Support Ticket">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Customer name</FieldLabel>
              <input required className={inputClassName} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Email</FieldLabel>
              <input className={inputClassName} value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} />
            </div>
          </div>
          <div>
            <FieldLabel>Subject</FieldLabel>
            <input required className={inputClassName} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Priority</FieldLabel>
            <select className={inputClassName} value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
          </div>
          <div>
            <FieldLabel>Description</FieldLabel>
            <textarea required rows={3} className={inputClassName} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create ticket</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
