import React, { useEffect, useState } from 'react';
import { BookOpen, Pause, Play, Plus, Sparkles } from 'lucide-react';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { db } from '../../lib/firebase.ts';
import { saveCompanyMemory, setCompanyWorkflowStatus, stableNumericId, updateCompanyProfile, type FsCompanyMemory } from '../../lib/firestore/index.ts';
import type { Company, KnowledgeDoc } from '../../types.ts';
import {
  FieldLabel,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  inputClassName,
} from '../ui.tsx';

export function MyCompanyView({
  company,
  onCompanyChange,
}: {
  company: Company;
  onCompanyChange: (c: Company) => void;
}) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [docModal, setDocModal] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState<KnowledgeDoc['docType']>('policy');
  const [docContent, setDocContent] = useState('');
  const [busyCeo, setBusyCeo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bannerFailed, setBannerFailed] = useState(false);

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const loadDocs = async () => {
    try {
      if (fsCompanyId) {
        const snap = await getDocs(query(collection(db, 'companies', fsCompanyId, 'company_memory'), limit(30)));
        setDocs(
          snap.docs.map((d) => {
            const m = d.data() as FsCompanyMemory;
            return {
              id: stableNumericId(m.id),
              companyId: company.id,
              title: m.title,
              docType: m.memoryType,
              content: m.content,
              allowedDepartments: ['all'],
              authorName: m.authorName || 'AutoCompany',
              createdAt: new Date().toISOString(),
            };
          }),
        );
        return;
      }
      const { data: json } = await apiJsonRequest<{ docs?: KnowledgeDoc[] }>(`/api/companies/${company.id}/knowledge`);
      setDocs(json.docs ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load company knowledge docs.');
      }
    }
  };

  useEffect(() => {
    void loadDocs();
  }, [company.id, fsCompanyId]);

  const handleCeoPlan = async () => {
    setBusyCeo(true);
    setError(null);
    try {
      if (fsCompanyId) {
        const { data } = await apiJsonRequest<{
          output?: { strategicPlan?: string };
        }>('/api/ai/ceo-plan', {
          method: 'POST',
          timeoutMs: 45_000,
          body: JSON.stringify({
            companyName: company.name,
            industry: company.industry,
            description: company.description,
            objectives: company.objectives,
            initialIdea: company.initialIdea,
            goals: company.goals,
            targetCustomers: company.targetCustomers,
          }),
        });
        const plan = data.output?.strategicPlan;
        if (!plan) throw new Error('CEO plan endpoint returned no strategicPlan text.');
        await updateCompanyProfile(fsCompanyId, { ceoStrategicPlan: plan });
        onCompanyChange({ ...company, ceoStrategicPlan: plan });
        return;
      }
      const { data: json } = await apiJsonRequest<{ company: Company }>(
        `/api/companies/${company.id}/ceo/bootstrap`,
        { method: 'POST' },
      );
      onCompanyChange(json.company);
      await loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate strategic plan');
    } finally {
      setBusyCeo(false);
    }
  };

  const handleToggleWorkflow = async () => {
    const next = company.workflowStatus === 'active' ? 'paused' : 'active';
    setError(null);
    try {
      if (fsCompanyId) {
        await setCompanyWorkflowStatus(fsCompanyId, next);
        onCompanyChange({ ...company, workflowStatus: next });
        return;
      }
      const { data: json } = await apiJsonRequest<{ company: Company }>(`/api/companies/${company.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ workflowStatus: next }),
      });
      onCompanyChange(json.company);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update workflow status.');
    }
  };

  const handleAddDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (fsCompanyId) {
        await saveCompanyMemory(fsCompanyId, {
          title: docTitle,
          memoryType: docType === 'policy' || docType === 'decision' ? docType : 'fact',
          content: docContent,
          tags: [docType],
          authorName: 'Founder',
        });
        setDocModal(false);
        setDocTitle('');
        setDocContent('');
        await loadDocs();
        return;
      }
      await apiJsonRequest(`/api/companies/${company.id}/knowledge`, {
        method: 'POST',
        body: JSON.stringify({
          title: docTitle,
          docType,
          content: docContent,
          allowedDepartments: ['all'],
        }),
      });
      setDocModal(false);
      setDocTitle('');
      setDocContent('');
      await loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save knowledge document.');
    }
  };

  return (
    <div className="space-y-8">
      {/* Subtle architectural banner */}
      <div className="relative h-44 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-950">
        {!bannerFailed ? (
          <img
            src="/src/assets/images/executive_atrium_banner_1798556739459.jpg"
            alt="Executive headquarters atrium"
            referrerPolicy="no-referrer"
            onError={() => setBannerFailed(true)}
            className="w-full h-full object-cover opacity-65"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-r from-slate-950 via-indigo-950/60 to-slate-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F1A]/90 via-[#0B0F1A]/40 to-transparent flex flex-col justify-end p-6">
          <div className="text-xs text-slate-300">{company.industry} · {company.companySize}</div>
          <h1 className="text-2xl font-semibold text-white tracking-tight mt-0.5">{company.name}</h1>
        </div>
      </div>

      <PageHeader
        title="Company Charter & Memory"
        description="Founder vision, CEO strategic plan, and the shared knowledge base used by agents during decision-making."
        actions={
          <>
            <SecondaryButton onClick={handleToggleWorkflow}>
              {company.workflowStatus === 'active' ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  Pause workflows
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  Resume workflows
                </>
              )}
            </SecondaryButton>
            <PrimaryButton onClick={handleCeoPlan} disabled={busyCeo || company.workflowStatus === 'paused'}>
              <Sparkles className="w-3.5 h-3.5" />
              {busyCeo ? 'Generating plan...' : 'Refresh CEO plan'}
            </PrimaryButton>
          </>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-5">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Founding details</h2>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Description</dt>
                <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{company.description}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Initial product / service idea</dt>
                <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{company.initialIdea}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Business objectives</dt>
                <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{company.objectives}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Target customers</dt>
                <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{company.targetCustomers}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Governance preference</dt>
                <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{company.operationalPreferences}</dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pb-3 border-b border-slate-200 dark:border-slate-800">
            CEO strategic plan (AI-generated)
          </h2>
          {company.ceoStrategicPlan ? (
            <pre className="mt-4 whitespace-pre-wrap font-sans text-sm text-slate-700 dark:text-slate-300 leading-relaxed max-h-96 overflow-y-auto">
              {company.ceoStrategicPlan}
            </pre>
          ) : (
            <div className="py-12 text-center text-sm text-slate-500">
              No strategic plan generated yet. Click “Refresh CEO plan” above to have the AI CEO synthesize your vision into departmental KPIs and recommended teams.
            </div>
          )}
        </div>
      </div>

      {/* Knowledge Base */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-indigo-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Company knowledge base & memory
            </h2>
          </div>
          <SecondaryButton onClick={() => setDocModal(true)}>
            <Plus className="w-3.5 h-3.5" />
            Add document
          </SecondaryButton>
        </div>
        <div className="divide-y divide-slate-200 dark:divide-slate-800/70">
          {docs.map((doc) => (
            <div key={doc.id} className="px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium text-slate-900 dark:text-slate-100">{doc.title}</h3>
                <span className="text-xs text-slate-500">
                  {doc.docType} · {doc.authorName} · Access: {doc.allowedDepartments.join(', ')}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 whitespace-pre-wrap line-clamp-4">
                {doc.content}
              </p>
            </div>
          ))}
        </div>
      </div>

      <Modal open={docModal} onClose={() => setDocModal(false)} title="Add Knowledge Base Document">
        <form onSubmit={handleAddDoc} className="space-y-4">
          <div>
            <FieldLabel>Title</FieldLabel>
            <input required className={inputClassName} value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Document type</FieldLabel>
            <select className={inputClassName} value={docType} onChange={(e) => setDocType(e.target.value)}>
              <option value="policy">Policy</option>
              <option value="mission">Mission</option>
              <option value="requirements">Requirements</option>
              <option value="research">Research</option>
              <option value="decision">Decision</option>
            </select>
          </div>
          <div>
            <FieldLabel>Content</FieldLabel>
            <textarea required rows={5} className={inputClassName} value={docContent} onChange={(e) => setDocContent(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setDocModal(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Save document</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
