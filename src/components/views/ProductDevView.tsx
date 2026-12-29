import React, { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { Artifact, Company } from '../../types.ts';
import {
  EmptyState,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

export function ProductDevView({ company }: { company: Company }) {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [brief, setBrief] = useState('');
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<Artifact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const load = async () => {
    setLoading(true);
    const res = await authFetch(`/api/companies/${company.id}/artifacts`);
    const json = await res.json();
    if (res.ok) setArtifacts(json.artifacts ?? []);
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, [company.id]);

  const handleRunPipeline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (brief.trim().length < 10) return;
    setRunning(true);
    setError(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/product-pipeline`, {
        method: 'POST',
        body: JSON.stringify({ featureBrief: brief }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Pipeline failed');
      setBrief('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run pipeline');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Product Development Studio"
        description="Sequential multi-agent workflow: Product Manager → Architect → Developer → QA → Security Review. Generated code and tests are stored for review and never executed automatically."
      />

      {/* Pipeline Launcher */}
      <div className="grid lg:grid-cols-12 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="lg:col-span-4 relative min-h-48 bg-slate-950">
          {!imgFailed ? (
            <img
              src="/src/assets/images/product_architecture_visual_1798556739376.jpg"
              alt="Layered product architecture sculpture"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-slate-900 to-indigo-950" />
          )}
        </div>
        <form onSubmit={handleRunPipeline} className="lg:col-span-8 p-6 flex flex-col justify-center space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Launch 5-stage engineering workflow
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Describe a feature or module. Five specialized AI agents will sequentially generate requirements, schema architecture, code draft, QA test matrix, and security audit.
            </p>
          </div>
          {error && (
            <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          <textarea
            required
            minLength={10}
            rows={3}
            className={inputClassName}
            placeholder="e.g., Build a role-based vendor approval API with audit trail, email notification drafts, and PostgreSQL schema."
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            disabled={running || company.workflowStatus === 'paused'}
          />
          <div className="flex justify-end">
            <PrimaryButton type="submit" disabled={running || brief.trim().length < 10 || company.workflowStatus === 'paused'}>
              <Play className="w-3.5 h-3.5" />
              {running ? 'Running 5-agent pipeline...' : 'Generate engineering artifacts'}
            </PrimaryButton>
          </div>
        </form>
      </div>

      {/* Artifacts Table */}
      {loading ? (
        <LoadingRows count={4} />
      ) : artifacts.length === 0 ? (
        <EmptyState
          title="No engineering artifacts yet"
          description="Submit a feature brief above to generate linked PRD, architecture, code draft, QA plan, and security audit artifacts."
        />
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="px-5 py-3 font-medium">Artifact</th>
                <th className="px-5 py-3 font-medium">Type</th>
                <th className="px-5 py-3 font-medium">Author</th>
                <th className="px-5 py-3 font-medium">Runtime status</th>
                <th className="px-5 py-3 font-medium">Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {artifacts.map((art) => (
                <tr key={art.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  <td className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => setSelected(art)}
                      className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-indigo-500"
                    >
                      {art.title}
                    </button>
                  </td>
                  <td className="px-5 py-3 text-xs capitalize text-slate-600 dark:text-slate-400">
                    {art.artifactType.replace(/_/g, ' ')}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400">{art.createdByName}</td>
                  <td className="px-5 py-3 text-xs text-amber-700 dark:text-amber-400">
                    {art.isExecuted ? 'Executed' : 'Not executed'}
                  </td>
                  <td className="px-5 py-3"><StatusText status={art.reviewStatus} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.title ?? 'Artifact'} wide>
        {selected && (
          <div className="space-y-3 text-sm">
            <div className="text-xs text-slate-500">
              {selected.createdByName} · {selected.artifactType.replace(/_/g, ' ')} ·{' '}
              {selected.isExecuted ? 'Executed' : 'Draft artifact — not executed in a live runtime'}
            </div>
            <pre className="whitespace-pre-wrap font-mono text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-4 text-slate-800 dark:text-slate-200 max-h-[60vh] overflow-y-auto">
              {selected.content}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  );
}
