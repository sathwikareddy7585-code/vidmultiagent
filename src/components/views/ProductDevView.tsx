import React, { useEffect, useState } from 'react';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import { Code2, Cpu, Play, Plus, Sparkles } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { db } from '../../lib/firebase.ts';
import { createProject, listProjects, stableNumericId, type FsArtifact, type FsProject } from '../../lib/firestore/index.ts';
import type { Artifact, Company, DevProject, ExecutionCapabilities } from '../../types.ts';
import { Phase4CommandCenter } from '../dev/Phase4CommandCenter.tsx';
import { WorkspacePanel } from '../dev/WorkspacePanel.tsx';
import {
  EmptyState,
  FieldLabel,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

export function ProductDevView({ company, refreshKey = 0 }: { company: Company; refreshKey?: number }) {
  const [section, setSection] = useState<'phase4' | 'autonomous' | 'artifacts'>('phase4');

  // Autonomous engine state
  const [devProjects, setDevProjects] = useState<DevProject[]>([]);
  const [capabilities, setCapabilities] = useState<ExecutionCapabilities | null>(null);
  const [selectedDevProjectId, setSelectedDevProjectId] = useState<number | null>(null);
  const [loadingDev, setLoadingDev] = useState(true);
  const [projName, setProjName] = useState('');
  const [projIdea, setProjIdea] = useState('');
  const [techStack, setTechStack] = useState<'react-fastapi-sqlite' | 'react-node-sqlite'>('react-fastapi-sqlite');
  const [executionStyle, setExecutionStyle] = useState<'quota_smart' | 'multi_turn'>('quota_smart');
  const [autoStart, setAutoStart] = useState(true);
  const [creating, setCreating] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);

  // Preserved Phase 1 artifact pipeline state
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [loadingArtifacts, setLoadingArtifacts] = useState(false);
  const [brief, setBrief] = useState('');
  const [runningPipeline, setRunningPipeline] = useState(false);
  const [selectedArtifact, setSelectedArtifact] = useState<Artifact | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;
  const [firestoreMode, setFirestoreMode] = useState(Boolean(fsCompanyId));

  const mapFsProjectToDev = (p: FsProject): DevProject => ({
    id: stableNumericId(p.id),
    companyId: company.id,
    name: p.name,
    slug: p.id,
    idea: p.description || '',
    requirementsOverride: null,
    techStack: (p.techStack?.includes('fastapi') ? 'react-fastapi-sqlite' : 'react-node-sqlite') as DevProject['techStack'],
    workspaceRelPath: `firestore://projects/${p.id}`,
    status: (p.status === 'planned' ? 'queued' : p.status === 'active' ? 'running' : p.status) as DevProject['status'],
    currentStage: p.currentStage || 'initialized',
    executionMode: 'browser_export',
    previewUrl: null,
    previewStatus: 'stopped',
    healthStatus: 'unknown',
    maxToolCallsPerStep: 1,
    maxDebugRetries: 1,
    totalToolCalls: 0,
    totalInputChars: 0,
    totalOutputChars: 0,
    estimatedCostUsd: '0',
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const loadDevProjectsFromFirestore = async (targetFsId: string) => {
    const items = await listProjects(targetFsId, 50);
    setDevProjects(items.map(mapFsProjectToDev));
    setCapabilities({
      nodeVersion: null,
      npmAvailable: false,
      pythonVersion: null,
      pythonHasPip: false,
      pythonHasFastApi: false,
      pythonHasPytest: false,
      gitVersion: null,
      localSandboxEnabled: false,
      dockerAvailable: false,
      externalWorkerConfigured: false,
      activeMode: 'unavailable',
      limitations: [
        'Running in Cloud Firestore + Vercel Serverless mode. Nested Docker/FastAPI sandbox workspaces are unavailable here; use Phase 4 Execution Engine for real AI artifacts & browser ZIP export.',
      ],
    });
    setFirestoreMode(true);
  };

  const loadDevProjects = async () => {
    setLoadingDev(true);
    setDevError(null);
    try {
      if (fsCompanyId) {
        await loadDevProjectsFromFirestore(fsCompanyId);
        return;
      }
      const { data: json } = await apiJsonRequest<{
        devProjects?: DevProject[];
        capabilities?: ExecutionCapabilities | null;
      }>(`/api/companies/${company.id}/dev-projects`);
      setDevProjects(json.devProjects ?? []);
      setCapabilities(json.capabilities ?? null);
      setFirestoreMode(false);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsCompanyId) {
        try {
          await loadDevProjectsFromFirestore(fsCompanyId);
          return;
        } catch (fsErr) {
          setDevError(fsErr instanceof Error ? fsErr.message : 'Unable to load Firestore projects.');
          return;
        }
      }
      setDevError(err instanceof Error ? err.message : 'Unable to load development projects.');
    } finally {
      setLoadingDev(false);
    }
  };

  const loadArtifacts = async () => {
    setLoadingArtifacts(true);
    setArtifactError(null);
    try {
      if (fsCompanyId || firestoreMode) {
        const targetId = fsCompanyId;
        if (!targetId) {
          setArtifacts([]);
          return;
        }
        const projects = await listProjects(targetId, 5);
        const loaded: Artifact[] = [];
        for (const p of projects) {
          const snap = await getDocs(query(collection(db, 'companies', targetId, 'projects', p.id, 'artifacts'), limit(15)));
          for (const d of snap.docs) {
            const a = d.data() as FsArtifact;
            loaded.push({
              id: stableNumericId(a.id),
              companyId: company.id,
              projectId: stableNumericId(p.id),
              title: a.title || a.path || a.id,
              artifactType: a.artifactType,
              content: a.contentPreview || '',
              language: null,
              createdByName: a.createdByName || 'AutoCompany',
              reviewStatus: 'pending',
              isExecuted: false,
              createdAt: new Date().toISOString(),
            });
          }
        }
        setArtifacts(loaded);
        return;
      }
      const { data: json } = await apiJsonRequest<{ artifacts?: Artifact[] }>(`/api/companies/${company.id}/artifacts`);
      setArtifacts(json.artifacts ?? []);
    } catch (err) {
      setArtifactError(err instanceof Error ? err.message : 'Unable to load artifacts.');
    } finally {
      setLoadingArtifacts(false);
    }
  };

  useEffect(() => {
    void loadDevProjects();
  }, [company.id, fsCompanyId, refreshKey]);

  useEffect(() => {
    if (section === 'artifacts') void loadArtifacts();
  }, [company.id, fsCompanyId, section]);

  const handleCreateDevProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (projName.trim().length < 2 || projIdea.trim().length < 10) return;
    setCreating(true);
    setDevError(null);
    try {
      if (fsCompanyId || firestoreMode) {
        if (!fsCompanyId) {
          throw new Error('Sync your company to Cloud Firestore in Readiness settings before creating projects.');
        }
        await createProject(fsCompanyId, {
          name: projName.trim(),
          description: projIdea.trim(),
          techStack,
          priority: 'high',
        });
        setProjName('');
        setProjIdea('');
        await loadDevProjectsFromFirestore(fsCompanyId);
        return;
      }
      const { data: json } = await apiJsonRequest<{ devProject?: { id?: number } }>(
        `/api/companies/${company.id}/dev-projects`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: projName.trim(),
            idea: projIdea.trim(),
            techStack,
            executionStyle,
            autoStart,
          }),
        },
      );
      setProjName('');
      setProjIdea('');
      await loadDevProjects();
      if (json.devProject?.id) setSelectedDevProjectId(json.devProject.id);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err) && fsCompanyId) {
        try {
          await createProject(fsCompanyId, {
            name: projName.trim(),
            description: projIdea.trim(),
            techStack,
            priority: 'high',
          });
          setProjName('');
          setProjIdea('');
          await loadDevProjectsFromFirestore(fsCompanyId);
          return;
        } catch (fsErr) {
          setDevError(fsErr instanceof Error ? fsErr.message : 'Unable to create Firestore project.');
          return;
        }
      }
      setDevError(err instanceof Error ? err.message : 'Unable to create project workspace');
    } finally {
      setCreating(false);
    }
  };

  const handleRunPipeline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (brief.trim().length < 10) return;
    if (fsCompanyId || firestoreMode) {
      setArtifactError('Legacy Express artifact pipeline is not available in serverless mode. Switch to the "Phase 4 Execution Engine" tab to run real serverless AI steps and save artifacts to Cloud Firestore.');
      return;
    }
    setRunningPipeline(true);
    setArtifactError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/product-pipeline`, {
        method: 'POST',
        body: JSON.stringify({ featureBrief: brief }),
      });
      setBrief('');
      await loadArtifacts();
    } catch (err) {
      setArtifactError(err instanceof Error ? err.message : 'Unable to run pipeline');
    } finally {
      setRunningPipeline(false);
    }
  };

  if (selectedDevProjectId !== null) {
    return (
      <WorkspacePanel
        company={company}
        devProjectId={selectedDevProjectId}
        refreshKey={refreshKey}
        onBack={() => {
          setSelectedDevProjectId(null);
          void loadDevProjects();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Autonomous Product Development Studio"
        description="Real tool-calling multi-agent engineering workspaces: CEO → PM → CTO → DB/Backend/Frontend/AI → QA → Security → DevOps → Founder."
      />

      {/* Mode Switch */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setSection('phase4')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors ${
            section === 'phase4'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          Phase 4 Execution Engine
        </button>
        <button
          type="button"
          onClick={() => setSection('autonomous')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors ${
            section === 'autonomous'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" />
          Autonomous Engine
        </button>
        <button
          type="button"
          onClick={() => setSection('artifacts')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors ${
            section === 'artifacts'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          <Code2 className="w-3.5 h-3.5" />
          Engineering Artifacts
        </button>
      </div>

      {section === 'phase4' && (
        <Phase4CommandCenter
          company={company}
          onSelectProject={(id) => {
            setSection('autonomous');
            setSelectedDevProjectId(id);
            void loadDevProjects();
          }}
        />
      )}

      {section === 'autonomous' && (
        <div className="space-y-6">
          {/* Runtime Capabilities Strip */}
          {capabilities && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-700 dark:text-slate-300">
                <span>Execution Mode: <strong className="font-mono">{capabilities.activeMode}</strong></span>
                <span>·</span>
                <span>Node: <span className="font-mono">{capabilities.nodeVersion ?? 'missing'}</span></span>
                <span>·</span>
                <span>Python: <span className="font-mono">{capabilities.pythonVersion ?? 'missing'}</span> (pip: {String(capabilities.pythonHasPip)}, FastAPI: {String(capabilities.pythonHasFastApi)})</span>
                <span>·</span>
                <span>Docker: <span className="font-mono">{String(capabilities.dockerAvailable)}</span></span>
                <span>·</span>
                <span>External Worker: <span className="font-mono">{String(capabilities.externalWorkerConfigured)}</span></span>
              </div>
              {capabilities.limitations.length > 0 && (
                <ul className="list-disc pl-5 text-amber-700 dark:text-amber-300 space-y-0.5">
                  {capabilities.limitations.map((lim, i) => (
                    <li key={i}>{lim}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Create Autonomous Product Project */}
          <form
            onSubmit={handleCreateDevProject}
            className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-6 space-y-4"
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Launch new autonomous software product
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Creates an isolated `workspace/project_&lt;id&gt;/` repository and dispatches specialized Gemini function-calling agents to write real code, run real tests, self-heal failures, and prepare a downloadable release.
              </p>
            </div>
            {devError && (
              <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
                {devError}
              </div>
            )}
            <div className="grid sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <FieldLabel>Product Name</FieldLabel>
                <input
                  required
                  className={inputClassName}
                  placeholder="e.g., TaskFlow Manager"
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel>Target Stack</FieldLabel>
                <select
                  className={inputClassName}
                  value={techStack}
                  onChange={(e) => setTechStack(e.target.value as 'react-fastapi-sqlite' | 'react-node-sqlite')}
                >
                  <option value="react-fastapi-sqlite">React + Python FastAPI + SQLite</option>
                  <option value="react-node-sqlite">React + Node.js + SQLite</option>
                </select>
              </div>
            </div>
            <div>
              <FieldLabel>Product Idea & Requirements</FieldLabel>
              <textarea
                required
                minLength={10}
                rows={3}
                className={inputClassName}
                placeholder="Build a Task Management Application with a React frontend, Python FastAPI backend, database persistence, and functionality to create, view, update and delete tasks."
                value={projIdea}
                onChange={(e) => setProjIdea(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="min-w-[260px]">
                  <FieldLabel>Execution Mode</FieldLabel>
                  <select
                    className={inputClassName}
                    value={executionStyle}
                    onChange={(e) => setExecutionStyle(e.target.value as 'quota_smart' | 'multi_turn')}
                  >
                    <option value="quota_smart">Quota-Smart Native (~3–4 AI calls · Recommended)</option>
                    <option value="multi_turn">Full Multi-Turn Tool Loop (~25–50 AI calls)</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 pt-5">
                  <input
                    type="checkbox"
                    checked={autoStart}
                    onChange={(e) => setAutoStart(e.target.checked)}
                    className="rounded border-slate-400"
                  />
                  Start autonomous development immediately
                </label>
              </div>
              <PrimaryButton type="submit" disabled={creating || projName.trim().length < 2 || projIdea.trim().length < 10}>
                <Plus className="w-3.5 h-3.5" />
                {creating ? 'Initializing workspace...' : 'Create & build product'}
              </PrimaryButton>
            </div>
          </form>

          {/* Existing Autonomous Workspaces */}
          {loadingDev ? (
            <LoadingRows count={4} />
          ) : devProjects.length === 0 ? (
            <EmptyState
              title="No autonomous workspaces yet"
              description="Submit a product idea above to create an isolated project workspace and run the full multi-agent engineering lifecycle."
            />
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                      <th className="px-5 py-3 font-medium">Project</th>
                      <th className="px-5 py-3 font-medium">Stack</th>
                      <th className="px-5 py-3 font-medium">Stage</th>
                      <th className="px-5 py-3 font-medium">Tool Calls</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
                    {devProjects.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                        <td className="px-5 py-3">
                          <button
                            type="button"
                            onClick={() => {
                              if (firestoreMode) {
                                setSection('phase4');
                              } else {
                                setSelectedDevProjectId(p.id);
                              }
                            }}
                            className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-indigo-500"
                          >
                            {p.name}
                          </button>
                          <div className="text-xs font-mono text-slate-500">{p.workspaceRelPath}</div>
                        </td>
                        <td className="px-5 py-3 text-xs font-mono text-slate-600 dark:text-slate-400">{p.techStack}</td>
                        <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400">{p.currentStage ?? 'queued'}</td>
                        <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">{p.totalToolCalls}</td>
                        <td className="px-5 py-3"><StatusText status={p.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PRESERVED PHASE 1 ARTIFACTS PIPELINE */}
      {section === 'artifacts' && (
        <div className="space-y-6">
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
                  Launch 5-stage document draft pipeline
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Legacy text-artifact generator (does not write files to disk or execute code). Use the Autonomous Engine tab for real tool-calling builds.
                </p>
              </div>
              {artifactError && (
                <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
                  {artifactError}
                </div>
              )}
              <textarea
                required
                minLength={10}
                rows={3}
                className={inputClassName}
                placeholder="e.g., Build a role-based vendor approval API with audit trail."
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                disabled={runningPipeline || company.workflowStatus === 'paused'}
              />
              <div className="flex justify-end">
                <PrimaryButton type="submit" disabled={runningPipeline || brief.trim().length < 10 || company.workflowStatus === 'paused'}>
                  <Play className="w-3.5 h-3.5" />
                  {runningPipeline ? 'Running 5-agent pipeline...' : 'Generate engineering artifacts'}
                </PrimaryButton>
              </div>
            </form>
          </div>

          {loadingArtifacts ? (
            <LoadingRows count={4} />
          ) : artifacts.length === 0 ? (
            <EmptyState
              title="No engineering artifacts yet"
              description="Submit a feature brief above to generate draft PRD, architecture, code, QA, and security artifacts."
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
                          onClick={() => setSelectedArtifact(art)}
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

          <Modal open={Boolean(selectedArtifact)} onClose={() => setSelectedArtifact(null)} title={selectedArtifact?.title ?? 'Artifact'} wide>
            {selectedArtifact && (
              <div className="space-y-3 text-sm">
                <div className="text-xs text-slate-500">
                  {selectedArtifact.createdByName} · {selectedArtifact.artifactType.replace(/_/g, ' ')} ·{' '}
                  {selectedArtifact.isExecuted ? 'Executed' : 'Draft artifact — not executed in a live runtime'}
                </div>
                <pre className="whitespace-pre-wrap font-mono text-xs bg-slate-100 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-4 text-slate-800 dark:text-slate-200 max-h-[60vh] overflow-y-auto">
                  {selectedArtifact.content}
                </pre>
              </div>
            )}
          </Modal>
        </div>
      )}
    </div>
  );
}

