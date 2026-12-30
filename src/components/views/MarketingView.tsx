import React, { useEffect, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, MarketingCampaign } from '../../types.ts';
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

export function MarketingView({ company }: { company: Company }) {
  const [campaigns, setCampaigns] = useState<MarketingCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [channel, setChannel] = useState('LinkedIn & Blog');
  const [targetAudience, setTargetAudience] = useState(company.targetCustomers);
  const [objective, setObjective] = useState('');
  const [budget, setBudget] = useState('10000');

  const [error, setError] = useState<string | null>(null);
  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const load = async () => {
    setLoading(true);
    setError(null);
    if (fsCompanyId) {
      setCampaigns([]);
      setLoading(false);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ campaigns?: MarketingCampaign[] }>(
        `/api/companies/${company.id}/marketing`,
      );
      setCampaigns(json.campaigns ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load marketing campaigns.');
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
      setError('Marketing campaign persistence requires the Express backend in this version.');
      return;
    }
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/marketing`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          channel,
          targetAudience,
          objective,
          budgetEstimate: Number(budget) || 0,
        }),
      });
      setCreateOpen(false);
      setName('');
      setObjective('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create campaign.');
    }
  };

  const handleGenerate = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/marketing/${id}/generate`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate marketing copy.');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <LoadingRows count={4} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Marketing"
        description="Campaign planning, SEO keyword strategy, and AI-drafted launch content. All budget figures are simulated estimates."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New campaign
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-5">
        {campaigns.map((c) => (
          <div key={c.id} className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs text-slate-500">
                  {c.channel} · {c.isSimulated ? 'Simulated plan' : 'Live plan'}
                </div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">{c.name}</h3>
              </div>
              <StatusText status={c.status} />
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400">{c.objective}</p>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              Est. budget: ${Number(c.budgetEstimate ?? 0).toLocaleString()}
              {c.seoKeywords?.length > 0 ? ` · SEO: ${c.seoKeywords.join(', ')}` : ''}
            </div>
            {c.contentDraft && (
              <pre className="whitespace-pre-wrap font-sans text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-3 text-slate-700 dark:text-slate-300 max-h-48 overflow-y-auto">
                {c.contentDraft}
              </pre>
            )}
            <div className="pt-2 flex justify-end">
              <SecondaryButton
                onClick={() => handleGenerate(c.id)}
                disabled={busyId === c.id || company.workflowStatus === 'paused'}
              >
                <Sparkles className="w-3.5 h-3.5" />
                {busyId === c.id ? 'Generating...' : 'Generate copy & SEO'}
              </SecondaryButton>
            </div>
          </div>
        ))}
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Plan Marketing Campaign">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel>Campaign name</FieldLabel>
            <input required className={inputClassName} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Channel</FieldLabel>
              <input required className={inputClassName} value={channel} onChange={(e) => setChannel(e.target.value)} />
            </div>
            <div>
              <FieldLabel>Simulated budget (USD)</FieldLabel>
              <input type="number" min={0} className={inputClassName} value={budget} onChange={(e) => setBudget(e.target.value)} />
            </div>
          </div>
          <div>
            <FieldLabel>Target audience</FieldLabel>
            <input required className={inputClassName} value={targetAudience} onChange={(e) => setTargetAudience(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Objective</FieldLabel>
            <textarea required rows={3} className={inputClassName} value={objective} onChange={(e) => setObjective(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create campaign</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
