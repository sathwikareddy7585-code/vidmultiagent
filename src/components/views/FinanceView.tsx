import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, FinancialRecord } from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  MetricBlock,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

export function FinanceView({ company }: { company: Company }) {
  const [records, setRecords] = useState<FinancialRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const [recordType, setRecordType] = useState<'budget' | 'expense' | 'revenue' | 'forecast'>('budget');
  const [category, setCategory] = useState('Operations');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('15000');
  const [dataStatus, setDataStatus] = useState<'actual' | 'estimated' | 'simulated'>('simulated');
  const [period, setPeriod] = useState('2027-Q1');
  const [notes, setNotes] = useState('');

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
      const { data: json } = await apiJsonRequest<{ records?: FinancialRecord[] }>(`/api/companies/${company.id}/finance`);
      setRecords(json.records ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load financial records.');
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
      setError('Financial record persistence requires the Express backend in this version.');
      return;
    }
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/finance`, {
        method: 'POST',
        body: JSON.stringify({
          recordType,
          category,
          title,
          amount: Number(amount) || 0,
          dataStatus,
          period,
          notes,
        }),
      });
      setCreateOpen(false);
      setTitle('');
      setNotes('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create financial record.');
    }
  };

  if (loading) return <LoadingRows count={5} />;

  const sumBy = (type: string) =>
    records.filter((r) => r.recordType === type).reduce((s, r) => s + Number(r.amount), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Finance"
        description="Department budgets, forecasts, and proposed expenses. Simulated and estimated figures are explicitly labeled and never represent actual company revenue or cash."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            Add financial record
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <MetricBlock label="Proposed budgets" value={`$${sumBy('budget').toLocaleString()}`} context="Simulated / pending approval" />
        <MetricBlock label="Revenue forecasts" value={`$${sumBy('forecast').toLocaleString()}`} context="Estimated projections" />
        <MetricBlock label="Proposed expenses" value={`$${sumBy('expense').toLocaleString()}`} context="Requires Founder sign-off" />
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="px-5 py-3 font-medium">Item</th>
              <th className="px-5 py-3 font-medium">Type</th>
              <th className="px-5 py-3 font-medium">Period</th>
              <th className="px-5 py-3 font-medium">Data basis</th>
              <th className="px-5 py-3 font-medium text-right">Amount</th>
              <th className="px-5 py-3 font-medium">Approval</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
            {records.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                <td className="px-5 py-3">
                  <div className="font-medium text-slate-900 dark:text-slate-100">{r.title}</div>
                  <div className="text-xs text-slate-500">{r.category}{r.notes ? ` · ${r.notes}` : ''}</div>
                </td>
                <td className="px-5 py-3 text-xs capitalize text-slate-600 dark:text-slate-400">{r.recordType}</td>
                <td className="px-5 py-3 text-xs font-mono text-slate-600 dark:text-slate-400">{r.period}</td>
                <td className="px-5 py-3"><StatusText status={r.dataStatus} /></td>
                <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  ${Number(r.amount).toLocaleString()}
                </td>
                <td className="px-5 py-3"><StatusText status={r.approvalStatus} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add Financial Record">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel>Title</FieldLabel>
            <input required className={inputClassName} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Record type</FieldLabel>
              <select className={inputClassName} value={recordType} onChange={(e) => setRecordType(e.target.value as typeof recordType)}>
                <option value="budget">Budget</option>
                <option value="expense">Expense</option>
                <option value="revenue">Revenue</option>
                <option value="forecast">Forecast</option>
              </select>
            </div>
            <div>
              <FieldLabel>Data classification</FieldLabel>
              <select className={inputClassName} value={dataStatus} onChange={(e) => setDataStatus(e.target.value as typeof dataStatus)}>
                <option value="simulated">Simulated</option>
                <option value="estimated">Estimated</option>
                <option value="actual">Actual</option>
              </select>
            </div>
          </div>
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <FieldLabel>Amount (USD)</FieldLabel>
              <input type="number" min={0} required className={inputClassName} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Period</FieldLabel>
              <input required className={inputClassName} value={period} onChange={(e) => setPeriod(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Category</FieldLabel>
              <input required className={inputClassName} value={category} onChange={(e) => setCategory(e.target.value)} />
            </div>
          </div>
          <div>
            <FieldLabel>Notes</FieldLabel>
            <textarea rows={2} className={inputClassName} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Save & submit for approval</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
