import React, { useState } from 'react';
import { Building2 } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../lib/apiClient.ts';
import { auth } from '../lib/firebase.ts';
import {
  createOrSyncCompanyOrganization,
  mapFsCompanyToCompany,
  updateCompanyProfile,
} from '../lib/firestore/index.ts';
import type { Company } from '../types.ts';
import { FieldLabel, PrimaryButton, SecondaryButton, inputClassName } from './ui.tsx';

export function CompanyOnboarding({
  onCreated,
  onCancel,
}: {
  onCreated: (company: Company) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('Enterprise SaaS');
  const [description, setDescription] = useState('');
  const [initialIdea, setInitialIdea] = useState('');
  const [objectives, setObjectives] = useState('');
  const [goals, setGoals] = useState('');
  const [targetCustomers, setTargetCustomers] = useState('');
  const [companySize, setCompanySize] = useState('Startup (15-40 Agents)');
  const [operationalPreferences, setOperationalPreferences] = useState('Balanced Governance (Founder approves budgets & outreach)');
  const [includeDemoData, setIncludeDemoData] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fillExample = () => {
    setName('Helios Ops AI');
    setIndustry('B2B Operations Software');
    setDescription('An intelligent workflow platform that automates procurement reviews, SLA tracking, and vendor onboarding for mid-market operations teams.');
    setInitialIdea('Build a multi-tenant web platform combining automated vendor risk checks, approval workflows, and executive spend dashboards.');
    setObjectives('Launch a functional MVP architecture, assemble a pilot sales pipeline, and validate demand with 10 design partners.');
    setGoals('Reach 100 qualified demo leads and finalize v1 architecture blueprint within 90 days.');
    setTargetCustomers('Mid-market operations directors, finance leaders, and procurement teams (100-1,000 employees).');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setStatusNote(null);

    const payload = {
      name: name.trim(),
      industry: industry.trim(),
      description: description.trim(),
      initialIdea: initialIdea.trim(),
      objectives: objectives.trim(),
      goals: goals.trim(),
      targetCustomers: targetCustomers.trim(),
      companySize,
      operationalPreferences,
      includeDemoData,
    };

    try {
      if (payload.name.length < 2 || payload.industry.length < 2) {
        throw new Error('Company name and industry must be at least 2 characters.');
      }
      if (!auth.currentUser) {
        throw new Error('Please sign in with Firebase Authentication before creating a company.');
      }

      setStatusNote('Contacting backend service...');
      try {
        const res = await apiJsonRequest<{ company?: Company }>('/api/companies', {
          method: 'POST',
          body: JSON.stringify(payload),
          timeoutMs: 30_000,
        });
        if (!res.data?.company) {
          throw new Error('Backend did not return the created company record.');
        }
        const created = res.data.company;
        void createOrSyncCompanyOrganization({
          id: `co_pg_${created.id}`,
          name: created.name,
          industry: created.industry,
          description: created.description,
          objectives: created.objectives,
          initialIdea: created.initialIdea,
          companySize: created.companySize,
          operationalPreferences: created.operationalPreferences,
          goals: created.goals,
          targetCustomers: created.targetCustomers,
          workflowStatus: created.workflowStatus,
        }).catch((err) =>
          console.warn('Firestore company sync skipped:', err instanceof Error ? err.message : err),
        );
        onCreated(created);
        return;
      } catch (apiErr) {
        if (!shouldFallbackToFirestoreClient(apiErr)) {
          throw apiErr;
        }
      }

      // Serverless / Vercel path: persist full organization directly in Cloud Firestore under security rules
      if (!auth.currentUser.emailVerified) {
        throw new Error(
          'Your email address must be verified before creating a company in Cloud Firestore. Use the verification banner above or sign in with Google.',
        );
      }

      setStatusNote('Saving company, CEO, 11 departments, agents, and initial project to Cloud Firestore...');
      const fsCompany = await createOrSyncCompanyOrganization({
        name: payload.name,
        industry: payload.industry,
        description: payload.description,
        objectives: payload.objectives,
        initialIdea: payload.initialIdea,
        companySize: payload.companySize,
        operationalPreferences: payload.operationalPreferences,
        goals: payload.goals,
        targetCustomers: payload.targetCustomers,
        workflowStatus: 'active',
      });

      // Attempt real Gemini CEO strategic planning if server-side AI endpoint is configured
      let finalCompany = fsCompany;
      try {
        setStatusNote('Requesting CEO strategic plan...');
        const planRes = await apiJsonRequest<{ output?: { strategicPlan?: string } }>('/api/ai/ceo-plan', {
          method: 'POST',
          body: JSON.stringify({
            companyName: payload.name,
            industry: payload.industry,
            description: payload.description,
            initialIdea: payload.initialIdea,
            objectives: payload.objectives,
            goals: payload.goals,
            targetCustomers: payload.targetCustomers,
          }),
          timeoutMs: 45_000,
        });
        const planText = planRes.data?.output?.strategicPlan;
        if (planText) {
          await updateCompanyProfile(fsCompany.id, { ceoStrategicPlan: planText });
          finalCompany = { ...fsCompany, ceoStrategicPlan: planText };
        }
      } catch (planErr) {
        // Honest behavior: keep company safely created and note why CEO planning was skipped
        const reason = planErr instanceof Error ? planErr.message : 'CEO planning endpoint unavailable.';
        console.warn('[CompanyOnboarding] CEO strategic plan skipped:', reason);
      }

      onCreated(mapFsCompanyToCompany(finalCompany));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create company. Please try again.');
    } finally {
      setStatusNote(null);
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto py-8 px-4 sm:px-6">
      <div className="flex items-start justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 text-xs font-medium mb-2">
            <Building2 className="w-4 h-4" />
            <span>Founder Setup</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Establish your AI organization
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
            Provide your business vision. AutoCompany will immediately provision your AI CEO, C-suite executives, 11 departments, team leads, and specialized employees.
          </p>
        </div>
        <SecondaryButton onClick={fillExample} type="button">
          Fill example
        </SecondaryButton>
      </div>

      <form onSubmit={handleSubmit} className="mt-6 space-y-6">
        {error && (
          <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <FieldLabel>Company name</FieldLabel>
            <input
              required
              minLength={2}
              className={inputClassName}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Helios Ops AI"
            />
          </div>
          <div>
            <FieldLabel>Industry</FieldLabel>
            <input
              required
              minLength={2}
              className={inputClassName}
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              placeholder="e.g., Enterprise SaaS, FinTech, HealthTech"
            />
          </div>
        </div>

        <div>
          <FieldLabel>Company description</FieldLabel>
          <textarea
            required
            minLength={5}
            rows={2}
            className={inputClassName}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what the company does and its market position."
          />
        </div>

        <div>
          <FieldLabel>Initial product or service idea</FieldLabel>
          <textarea
            required
            minLength={5}
            rows={3}
            className={inputClassName}
            value={initialIdea}
            onChange={(e) => setInitialIdea(e.target.value)}
            placeholder="What should the AI CEO and Product/Engineering departments focus on building first?"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <FieldLabel>Business objectives</FieldLabel>
            <textarea
              required
              minLength={5}
              rows={2}
              className={inputClassName}
              value={objectives}
              onChange={(e) => setObjectives(e.target.value)}
              placeholder="Core outcomes for the next 90 days."
            />
          </div>
          <div>
            <FieldLabel>Target customers</FieldLabel>
            <textarea
              required
              minLength={3}
              rows={2}
              className={inputClassName}
              value={targetCustomers}
              onChange={(e) => setTargetCustomers(e.target.value)}
              placeholder="Who are the primary buyers and end users?"
            />
          </div>
        </div>

        <div>
          <FieldLabel>Business goals & KPIs</FieldLabel>
          <input
            required
            minLength={3}
            className={inputClassName}
            value={goals}
            onChange={(e) => setGoals(e.target.value)}
            placeholder="e.g., Validate MVP blueprint, generate 100 qualified demo leads"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <FieldLabel>Company size preference</FieldLabel>
            <select
              className={inputClassName}
              value={companySize}
              onChange={(e) => setCompanySize(e.target.value)}
            >
              <option>Lean (15-25 Agents)</option>
              <option>Startup (15-40 Agents)</option>
              <option>Scale-Up (40+ Agents)</option>
            </select>
          </div>
          <div>
            <FieldLabel>Operational governance</FieldLabel>
            <select
              className={inputClassName}
              value={operationalPreferences}
              onChange={(e) => setOperationalPreferences(e.target.value)}
            >
              <option>Strict Governance (Approve every major action)</option>
              <option>Balanced Governance (Founder approves budgets & outreach)</option>
              <option>Autonomous Drafts (Review outputs weekly)</option>
            </select>
          </div>
        </div>

        <label className="flex items-start gap-3 pt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={includeDemoData}
            onChange={(e) => setIncludeDemoData(e.target.checked)}
            className="mt-1 accent-indigo-600"
          />
          <span className="text-sm text-slate-700 dark:text-slate-300">
            Include clearly labeled starter demo data (sample sales leads, simulated Q1 budget envelope, initial projects, and kickoff board meeting)
          </span>
        </label>

        {statusNote && submitting && (
          <div className="p-3 rounded-md border border-indigo-500/30 bg-indigo-500/10 text-xs text-indigo-700 dark:text-indigo-300">
            {statusNote}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          {onCancel && (
            <SecondaryButton onClick={onCancel} type="button">
              Cancel
            </SecondaryButton>
          )}
          <PrimaryButton type="submit" disabled={submitting}>
            {submitting ? 'Provisioning organization...' : 'Create company & activate CEO'}
          </PrimaryButton>
        </div>
      </form>
    </div>
  );
}
