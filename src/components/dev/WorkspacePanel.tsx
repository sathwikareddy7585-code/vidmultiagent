import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileCode2,
  FolderOpen,
  GitCompare,
  HeartPulse,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { apiJsonRequest, isJsonContentType, safeParseJsonResponse } from '../../lib/apiClient.ts';
import { getAuthToken } from '../../lib/firebase.ts';
import type { Company, DevProjectSnapshot } from '../../types.ts';
import { PrimaryButton, SecondaryButton, StatusText, inputClassName } from '../ui.tsx';

type WorkspaceTab = 'pipeline' | 'files' | 'terminal' | 'tests' | 'preview';

export function WorkspacePanel({
  company,
  devProjectId,
  refreshKey,
  onBack,
}: {
  company: Company;
  devProjectId: number;
  refreshKey: number;
  onBack: () => void;
}) {
  const [snap, setSnap] = useState<DevProjectSnapshot | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('pipeline');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Files & Editor state
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileVersions, setFileVersions] = useState<Array<{ version: number; authorAgent: string; changeSummary: string; createdAt: string }>>([]);
  const [savingFile, setSavingFile] = useState(false);

  // Git diff state
  const [gitStatus, setGitStatus] = useState<string>('');
  const [gitDiff, setGitDiff] = useState<string>('');

  // Change request
  const [changeText, setChangeText] = useState('');

  const loadSnapshot = async () => {
    try {
      const { data: json } = await apiJsonRequest<DevProjectSnapshot>(
        `/api/companies/${company.id}/dev-projects/${devProjectId}`,
      );
      setSnap(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSnapshot();
  }, [company.id, devProjectId, refreshKey]);

  // Poll gently only while actively running (backed up by WebSocket live events)
  useEffect(() => {
    if (snap?.project.status !== 'running') return;
    const t = setInterval(() => {
      void loadSnapshot();
    }, 3500);
    return () => clearInterval(t);
  }, [snap?.project.status]);

  const openFile = async (relPath: string) => {
    setSelectedPath(relPath);
    try {
      const { data: json } = await apiJsonRequest<{
        file: { content?: string };
        versions?: Array<{ version: number; authorAgent: string; changeSummary: string; createdAt: string }>;
      }>(`/api/companies/${company.id}/dev-projects/${devProjectId}/file?path=${encodeURIComponent(relPath)}`);
      setFileContent(json.file?.content ?? '');
      setFileVersions(json.versions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open file');
    }
  };

  const handleSaveFile = async () => {
    if (!selectedPath) return;
    setSavingFile(true);
    setNotice(null);
    setError(null);
    try {
      const { data: json } = await apiJsonRequest<{ saved?: { version?: number } }>(
        `/api/companies/${company.id}/dev-projects/${devProjectId}/file`,
        {
          method: 'PUT',
          body: JSON.stringify({
            path: selectedPath,
            content: fileContent,
            changeSummary: 'Edited in Live Development Workspace',
          }),
        },
      );
      setNotice(`Saved ${selectedPath} (v${json.saved?.version ?? '?'})`);
      await openFile(selectedPath);
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save file');
    } finally {
      setSavingFile(false);
    }
  };

  const runAction = async (label: string, path: string, body?: Record<string, unknown>) => {
    setBusyAction(label);
    setError(null);
    setNotice(null);
    try {
      const { data: json } = await apiJsonRequest<Record<string, unknown>>(
        `/api/companies/${company.id}/dev-projects/${devProjectId}${path}`,
        {
          method: 'POST',
          body: body ? JSON.stringify(body) : undefined,
        },
      );
      setNotice(`${label} succeeded.`);
      await loadSnapshot();
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed`);
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const loadGitDiff = async () => {
    setBusyAction('git-diff');
    try {
      const { data: json } = await apiJsonRequest<{ statusOutput?: string; diffOutput?: string }>(
        `/api/companies/${company.id}/dev-projects/${devProjectId}/git-diff`,
      );
      setGitStatus(json.statusOutput ?? '');
      setGitDiff(json.diffOutput ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git diff failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadZip = async () => {
    try {
      const urlPath = `/api/companies/${company.id}/dev-projects/${devProjectId}/export`;
      const token = await getAuthToken();
      const res = await fetch(urlPath, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok || isJsonContentType(res)) {
        if (isJsonContentType(res)) {
          const errData = await safeParseJsonResponse<{ error?: string }>(res, urlPath);
          throw new Error(errData.error || `Export failed (HTTP ${res.status}).`);
        }
        throw new Error(`Export endpoint returned HTTP ${res.status}.`);
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('zip') && !ct.includes('octet-stream')) {
        throw new Error(`Export endpoint returned unexpected content-type "${ct || 'unknown'}".`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${snap?.project.slug ?? `project-${devProjectId}`}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export zip');
    }
  };

  const handleChangeRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changeText.trim().length < 5) return;
    await runAction('Save requirement update', '/change-request', { requirements: changeText.trim() });
    setChangeText('');
  };

  if (loading && !snap) {
    return <div className="text-sm text-slate-500 py-8">Loading workspace...</div>;
  }
  if (!snap) {
    return (
      <div className="space-y-3">
        <SecondaryButton onClick={onBack}>Back to projects</SecondaryButton>
        <div className="p-4 rounded border border-rose-500/30 bg-rose-500/10 text-sm text-rose-600 dark:text-rose-300">
          {error ?? 'Project workspace not found.'}
        </div>
      </div>
    );
  }

  const { project, steps, diskFiles, commandRuns, testResults, toolCalls, previews, events, usage, capabilities } = snap;
  const realFiles = diskFiles.filter((f) => !f.isDir);
  const latestPreview = previews[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <button type="button" onClick={onBack} className="hover:underline text-indigo-600 dark:text-indigo-400">
                ← All projects
              </button>
              <span>·</span>
              <span className="font-mono">{project.workspaceRelPath}</span>
              <span>·</span>
              <span>{project.techStack}</span>
              <span>·</span>
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {project.currentStage === 'quota_paused'
                  ? 'Paused (Quota Limit — Progress Preserved)'
                  : realFiles.length > 2 && testResults.some((t) => t.status === 'passed')
                    ? 'Generated & Validated (Export ZIP to Run)'
                    : realFiles.length > 1
                      ? 'Generated (Not Executed)'
                      : 'Queued'}
              </span>
            </div>
            <h2 className="text-xl font-semibold text-slate-900 dark:text-white">{project.name}</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-3xl">{project.idea}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {(project.status === 'queued' || project.status === 'failed' || project.status === 'paused') && (
              <PrimaryButton disabled={busyAction !== null} onClick={() => void runAction('Quota-Smart Native Build', '/run-native')}>
                <Play className="w-3.5 h-3.5" />
                {project.status === 'paused' ? 'Resume (Quota-Smart)' : 'Build (Quota-Smart)'}
              </PrimaryButton>
            )}
            {(project.status === 'queued' || project.status === 'failed') && (
              <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Start multi-turn loop', '/start')}>
                <RefreshCw className="w-3.5 h-3.5" />
                Full tool loop
              </SecondaryButton>
            )}
            {project.status === 'paused' && (
              <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Resume workflow', '/resume')}>
                <Play className="w-3.5 h-3.5" />
                Resume loop
              </SecondaryButton>
            )}
            {project.status === 'running' && (
              <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Pause workflow', '/pause')}>
                <Pause className="w-3.5 h-3.5" />
                Pause
              </SecondaryButton>
            )}
            {(project.status === 'running' || project.status === 'paused' || project.status === 'queued') && (
              <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Cancel workflow', '/cancel')}>
                <Square className="w-3.5 h-3.5" />
                Cancel
              </SecondaryButton>
            )}
            <SecondaryButton onClick={() => void handleDownloadZip()}>
              <Download className="w-3.5 h-3.5" />
              Export ZIP
            </SecondaryButton>
            <SecondaryButton onClick={() => void loadSnapshot()}>
              <RefreshCw className="w-3.5 h-3.5" />
            </SecondaryButton>
          </div>
        </div>

        {/* Live Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div>
            <div className="text-slate-500">Status</div>
            <div className="mt-0.5"><StatusText status={project.status} /></div>
          </div>
          <div>
            <div className="text-slate-500">Workspace Files</div>
            <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">{realFiles.length}</div>
          </div>
          <div>
            <div className="text-slate-500">Tool Calls</div>
            <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">{project.totalToolCalls}</div>
          </div>
          <div>
            <div className="text-slate-500">Commands Run</div>
            <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">{commandRuns.length}</div>
          </div>
          <div>
            <div className="text-slate-500">Est. API Cost</div>
            <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
              ${Number(project.estimatedCostUsd || 0).toFixed(4)}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {project.errorMessage && (
        <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300">
          Last workflow error: {project.errorMessage}
        </div>
      )}

      {/* Segmented Workspace Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg overflow-x-auto">
        {([
          ['pipeline', 'Pipeline & Activity'],
          ['files', `Files & Editor (${realFiles.length})`],
          ['terminal', `Terminal & Git (${commandRuns.length})`],
          ['tests', `Tests & Security (${testResults.length})`],
          ['preview', 'Preview & Deploy'],
        ] as Array<[WorkspaceTab, string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
              tab === key
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: PIPELINE & ACTIVITY */}
      {tab === 'pipeline' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800">
              {steps.map((st) => (
                <div key={st.id} className="p-4 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-400">G{st.parallelGroup}</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{st.title}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusText status={st.status} />
                      {(st.status === 'failed' || st.status === 'completed') && project.status !== 'running' && (
                        <button
                          type="button"
                          onClick={() => void runAction(`Retry ${st.stageKey}`, `/steps/${st.stageKey}/retry`)}
                          className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Retry
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {st.agentName} · {st.agentRole}
                    {st.dependsOnKeys.length > 0 && ` · depends on: ${st.dependsOnKeys.join(', ')}`}
                  </div>
                  {st.outputSummary && (
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{st.outputSummary}</p>
                  )}
                  {st.errorMessage && (
                    <p className="text-xs text-rose-600 dark:text-rose-400">{st.errorMessage}</p>
                  )}
                </div>
              ))}
            </div>

            {/* Founder Change Request */}
            <form onSubmit={handleChangeRequest} className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-3">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">Modify Requirements / Feature Change</div>
              <textarea
                rows={2}
                className={inputClassName}
                value={changeText}
                onChange={(e) => setChangeText(e.target.value)}
                placeholder="Specify requirement updates to pass to agents on next run/retry..."
              />
              <div className="flex justify-end">
                <SecondaryButton type="submit" disabled={changeText.trim().length < 5}>Save change request</SecondaryButton>
              </div>
            </form>
          </div>

          <div className="lg:col-span-5 space-y-4">
            {/* Live Activity Feed */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-medium">
                <span>Live Agent Activity</span>
                <span className="font-mono tabular-nums text-slate-500">{events.length} events</span>
              </div>
              <div className="max-h-96 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800/70 text-xs">
                {events.length === 0 ? (
                  <div className="p-4 text-slate-500">No events recorded yet.</div>
                ) : (
                  events.map((ev) => (
                    <div key={ev.id} className="px-4 py-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-700 dark:text-slate-300">{ev.agentName}</span>
                        <span className="font-mono">{ev.eventType}</span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400 break-words">{ev.summary}</p>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Tool Call Audit */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-medium">
                <span>Gemini Tool Calls</span>
                <span className="font-mono tabular-nums text-slate-500">{toolCalls.length}</span>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800/70 text-xs">
                {toolCalls.length === 0 ? (
                  <div className="p-4 text-slate-500">No tool calls yet.</div>
                ) : (
                  toolCalls.map((tc) => (
                    <div key={tc.id} className="px-4 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-slate-800 dark:text-slate-200 truncate">{tc.toolName}</div>
                        <div className="text-[11px] text-slate-500 truncate">{tc.agentName}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
                        <StatusText status={tc.status} />
                        <span className="text-slate-400">{tc.durationMs}ms</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* API Usage */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-2 text-xs">
              <div className="font-medium text-slate-900 dark:text-slate-100">API Usage & Cost</div>
              <div className="flex justify-between text-slate-500">
                <span>Gemini calls logged</span>
                <span className="font-mono tabular-nums">{usage.length}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Chars in / out</span>
                <span className="font-mono tabular-nums">{project.totalInputChars} / {project.totalOutputChars}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Estimated cost (indicative)</span>
                <span className="font-mono tabular-nums">${Number(project.estimatedCostUsd || 0).toFixed(5)}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FILES & EDITOR */}
      {tab === 'files' && (
        <div className="grid lg:grid-cols-12 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden min-h-[480px]">
          <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 p-3 space-y-1 max-h-[600px] overflow-y-auto">
            <div className="px-2 py-1 text-xs font-medium text-slate-500 flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5" />
              Workspace files ({realFiles.length})
            </div>
            {realFiles.length === 0 ? (
              <div className="px-2 py-4 text-xs text-slate-500">No files created yet.</div>
            ) : (
              realFiles.map((f) => (
                <button
                  key={f.relPath}
                  type="button"
                  onClick={() => void openFile(f.relPath)}
                  className={`w-full flex items-center justify-between gap-2 text-left px-2.5 py-1.5 rounded text-xs transition-colors ${
                    selectedPath === f.relPath
                      ? 'bg-indigo-600/15 text-indigo-700 dark:text-indigo-300 font-medium'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{f.relPath}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[10px] text-slate-400 shrink-0">{f.sizeBytes}B</span>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-8 flex flex-col">
            {!selectedPath ? (
              <div className="p-8 text-xs text-slate-500">Select a file from the workspace tree to view or edit real source code.</div>
            ) : (
              <>
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-mono text-slate-800 dark:text-slate-200 truncate">{selectedPath}</div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-500 font-mono">
                      {fileVersions.length} version(s)
                    </span>
                    <PrimaryButton onClick={() => void handleSaveFile()} disabled={savingFile}>
                      <Save className="w-3.5 h-3.5" />
                      {savingFile ? 'Saving...' : 'Save'}
                    </PrimaryButton>
                  </div>
                </div>
                <textarea
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  spellCheck={false}
                  className="flex-1 min-h-[380px] p-4 font-mono text-xs bg-slate-50 dark:bg-[#0B0F1A] text-slate-900 dark:text-slate-100 focus:outline-none resize-y"
                />
                {fileVersions.length > 0 && (
                  <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 max-h-28 overflow-y-auto">
                    {fileVersions.map((v) => (
                      <div key={v.version} className="flex items-center justify-between gap-2 py-0.5">
                        <span>v{v.version} · {v.authorAgent} · {v.changeSummary}</span>
                        <span className="font-mono">{new Date(v.createdAt).toLocaleTimeString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TERMINAL & GIT */}
      {tab === 'terminal' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Run verification', '/verify')}>
              <Wrench className="w-3.5 h-3.5" />
              {busyAction === 'Run verification' ? 'Running checks...' : 'Run real verification'}
            </SecondaryButton>
            <SecondaryButton disabled={busyAction !== null} onClick={() => void loadGitDiff()}>
              <GitCompare className="w-3.5 h-3.5" />
              Inspect git diff
            </SecondaryButton>
          </div>

          {(gitStatus || gitDiff) && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-2 text-xs">
              <div className="font-medium text-slate-900 dark:text-slate-100">Git Status & Diff</div>
              <pre className="whitespace-pre-wrap font-mono bg-slate-50 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-3 text-slate-700 dark:text-slate-300 max-h-56 overflow-y-auto">
                {gitStatus}
                {'\n'}
                {gitDiff}
              </pre>
            </div>
          )}

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 text-xs font-medium flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5" />
              Executed Command Log
            </div>
            {commandRuns.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">No commands executed yet.</div>
            ) : (
              commandRuns.map((cmd) => (
                <div key={cmd.id} className="p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-slate-900 dark:text-slate-100 break-all">
                      $ {cmd.binary} {(cmd.argsJson ?? []).join(' ')}
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-slate-500">
                      <StatusText status={cmd.status} />
                      <span>exit {cmd.exitCode ?? '—'}</span>
                      <span>{cmd.durationMs}ms</span>
                      <span>{cmd.executionMode}</span>
                    </div>
                  </div>
                  {(cmd.stdout || cmd.stderr) && (
                    <pre className="whitespace-pre-wrap font-mono text-[11px] bg-slate-50 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-3 text-slate-700 dark:text-slate-300 max-h-48 overflow-y-auto">
                      {cmd.stdout}
                      {cmd.stderr ? `\n[stderr]\n${cmd.stderr}` : ''}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 4: TESTS & SECURITY */}
      {tab === 'tests' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Run verification', '/verify')}>
              <Wrench className="w-3.5 h-3.5" />
              Re-run tests & security scan
            </SecondaryButton>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800">
            {testResults.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">No verification runs recorded yet.</div>
            ) : (
              testResults.map((tr) => (
                <div key={tr.id} className="p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                      {tr.status === 'passed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      ) : tr.status === 'failed' ? (
                        <XCircle className="w-4 h-4 text-rose-500" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-amber-500" />
                      )}
                      <span>{tr.suiteName}</span>
                      <span className="font-mono text-slate-400">({tr.runType})</span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-slate-500">
                      <StatusText status={tr.status} />
                      <span>{tr.passedCount} passed · {tr.failedCount} failed</span>
                    </div>
                  </div>
                  {tr.output && (
                    <pre className="whitespace-pre-wrap font-mono text-[11px] bg-slate-50 dark:bg-[#0B0F1A] border border-slate-200 dark:border-slate-800 rounded p-3 text-slate-700 dark:text-slate-300 max-h-56 overflow-y-auto">
                      {tr.output}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 5: PREVIEW & DEPLOY */}
      {tab === 'preview' && (
        <div className="space-y-5">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Application Preview Gateway</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Execution mode: <span className="font-mono">{capabilities.activeMode}</span> · Docker worker configured: <span className="font-mono">{String(capabilities.externalWorkerConfigured)}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Start preview', '/preview/start')}>
                  <Play className="w-3.5 h-3.5" />
                  Start preview
                </SecondaryButton>
                <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Health check', '/preview/health')}>
                  <HeartPulse className="w-3.5 h-3.5" />
                  Health check
                </SecondaryButton>
                <SecondaryButton disabled={busyAction !== null} onClick={() => void runAction('Stop preview', '/preview/stop')}>
                  <Square className="w-3.5 h-3.5" />
                  Stop
                </SecondaryButton>
                <PrimaryButton disabled={busyAction !== null} onClick={() => void runAction('Request deployment approval', '/request-deploy')}>
                  Approve release
                </PrimaryButton>
              </div>
            </div>

            {latestPreview?.status === 'running' && latestPreview.previewUrl ? (
              <div className="space-y-2">
                <div className="text-xs text-emerald-600 dark:text-emerald-400 font-mono">
                  Live preview running at {latestPreview.previewUrl}
                </div>
                <iframe
                  title={`${project.name} live preview`}
                  src={latestPreview.previewUrl}
                  sandbox="allow-scripts allow-forms allow-same-origin"
                  className="w-full h-[460px] rounded border border-slate-200 dark:border-slate-800 bg-white"
                />
              </div>
            ) : (
              <div className="p-4 rounded border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 space-y-2">
                <div className="font-medium">
                  {latestPreview?.status === 'unavailable' || !capabilities.externalWorkerConfigured
                    ? 'Live container preview unavailable on this host runtime'
                    : 'Preview is stopped'}
                </div>
                <p>
                  {latestPreview?.logs ||
                    'This container does not include Docker or FastAPI/pip packages. Use the included /worker/docker-compose.yml on a Docker host and set EXECUTION_WORKER_URL + EXECUTION_WORKER_TOKEN in Settings > Secrets, or click Export ZIP to run the generated project locally.'}
                </p>
                <pre className="font-mono text-[11px] bg-slate-950/80 text-slate-100 rounded p-3 overflow-x-auto">
                  {`# Option A: Attach external Docker worker
docker compose -f worker/docker-compose.yml up -d --build

# Option B: Export ZIP and run locally
unzip ${project.slug}.zip && cd ${project.slug}`}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
