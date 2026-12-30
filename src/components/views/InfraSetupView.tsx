import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Copy,
  Check,
  Terminal,
  ShieldCheck,
  Server,
  Database,
  Cpu,
  FolderOpen,
  KeyRound,
  Layers,
  Sparkles,
  Download,
  Bot,
  HardDrive,
} from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import type { Company, InfrastructureReport, InfraCheckItem, ServiceHealthState } from '../../types.ts';
import { FirebaseReadinessPanel } from '../firebase/FirebaseReadinessPanel.tsx';
import { PageHeader, PrimaryButton, SecondaryButton, inputClassName } from '../ui.tsx';

function statusBadge(status: ServiceHealthState) {
  switch (status) {
    case 'ready':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Ready
        </span>
      );
    case 'degraded':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          Limited
        </span>
      );
    case 'optional_unconfigured':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
          Optional
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400">
          <XCircle className="w-3.5 h-3.5" />
          Unavailable
        </span>
      );
  }
}

function checkIcon(key: InfraCheckItem['key']) {
  switch (key) {
    case 'ollama':
      return Bot;
    case 'gemini':
      return Sparkles;
    case 'database':
      return Database;
    case 'execution_provider':
      return Server;
    case 'docker':
      return Cpu;
    case 'workspace':
      return FolderOpen;
    case 'auth':
      return KeyRound;
    case 'background_queue':
      return Layers;
  }
}

export function InfraSetupView({ activeCompany }: { activeCompany?: Company | null }) {
  const [report, setReport] = useState<InfrastructureReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [pullModelInput, setPullModelInput] = useState('qwen2.5-coder:3b');
  const [pulling, setPulling] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [aiTest, setAiTest] = useState<{ loading: boolean; ok?: boolean; message?: string }>({ loading: false });
  const [execTest, setExecTest] = useState<{ loading: boolean; ok?: boolean; message?: string }>({ loading: false });
  const [workerProbe, setWorkerProbe] = useState<{ loading: boolean; ok?: boolean; message?: string }>({ loading: false });

  const loadStatus = async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: r } = await apiJsonRequest<InfrastructureReport>('/api/infra/status');
      setReport(r);
      if (r.hardware?.activeProfile?.recommendedModels?.[0]) {
        setPullModelInput(r.hardware.activeProfile.recommendedModels[0]);
      }
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err)) {
        setNotice('Running in Vercel Serverless + Cloud Firestore mode. Local Express/Ollama/Docker diagnostics (/api/infra/*) are only active in local self-hosted dev.');
        setReport(null);
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd(null), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const updateAiSettings = async (patch: Record<string, string>) => {
    setSavingSettings(true);
    setNotice(null);
    setError(null);
    try {
      await apiJsonRequest('/api/infra/ai-settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setNotice('Local AI configuration saved.');
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handlePullModel = async () => {
    if (!pullModelInput.trim()) return;
    setPulling(true);
    setError(null);
    setNotice(null);
    try {
      const { data: json } = await apiJsonRequest<{ model?: string }>('/api/infra/ollama/pull', {
        method: 'POST',
        body: JSON.stringify({ model: pullModelInput.trim() }),
      });
      setNotice(`Downloaded ${json.model || pullModelInput.trim()} cleanly.`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPulling(false);
    }
  };

  const runLocalAiTest = async () => {
    setAiTest({ loading: true });
    try {
      const { data: json } = await apiJsonRequest<{ ok?: boolean; message?: string; error?: string; latencyMs?: number }>(
        '/api/infra/test-ollama',
        { method: 'POST' },
      );
      setAiTest({
        loading: false,
        ok: Boolean(json.ok),
        message: `${json.message || json.error || 'Done'}${json.latencyMs ? ` (${json.latencyMs}ms)` : ''}`,
      });
    } catch (err) {
      setAiTest({ loading: false, ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const runExecTest = async () => {
    setExecTest({ loading: true });
    try {
      const { data: json } = await apiJsonRequest<{ ok?: boolean; message?: string; error?: string }>(
        '/api/infra/test-execution',
        { method: 'POST' },
      );
      setExecTest({
        loading: false,
        ok: Boolean(json.ok),
        message: json.message || json.error || 'Done',
      });
    } catch (err) {
      setExecTest({ loading: false, ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const runWorkerPing = async () => {
    setWorkerProbe({ loading: true });
    try {
      const { data: json } = await apiJsonRequest<{ reachable?: boolean; statusCode?: number; error?: string }>(
        '/api/infra/test-worker',
        { method: 'POST' },
      );
      setWorkerProbe({
        loading: false,
        ok: Boolean(json.reachable),
        message: json.reachable
          ? `Execution worker reachable (HTTP ${json.statusCode ?? 200}).`
          : json.error || 'Worker unreachable.',
      });
    } catch (err) {
      setWorkerProbe({ loading: false, ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const chatModels = report?.ollama.models.filter((m) => !m.isEmbedding) ?? [];

  return (
    <div className="space-y-6 max-w-5xl">
      <PageHeader
        title="Native Google AI Studio Readiness"
        description="Automatic capability check for platform-managed Gemini AI, PostgreSQL storage, workspace isolation, validation tools, and optional self-hosted local mode. Zero manual API keys required."
        actions={
          <SecondaryButton onClick={() => void loadStatus()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh status
          </SecondaryButton>
        }
      />

      {/* Complete Native Firebase & Cloud Firestore Readiness Panel */}
      <FirebaseReadinessPanel activeCompany={activeCompany} />

      {/* Native Capabilities vs Platform Limitations */}
      {report && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border border-emerald-500/25 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-2">
            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              Active Native Capabilities (Zero Setup)
            </div>
            <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
              <li>• Managed Gemini AI ({report.aiProvider.model || 'platform-managed'}) — no manual key entry</li>
              <li>• Persistent PostgreSQL storage for companies, agents, tasks & files</li>
              <li>• Isolated workspace repositories & downloadable ZIP source export</li>
              <li>• Real allowlisted validation (`node --check`, `node --test`, `py_compile`, `unittest`, security scan)</li>
              <li>• Live WebSocket events, Founder approvals & Quota-Smart Native Mode</li>
            </ul>
          </div>
          <div className="border border-amber-500/25 rounded-lg bg-white dark:bg-[#101624] p-4 space-y-2">
            <div className="text-xs font-semibold text-amber-700 dark:text-amber-400">
              Honest Environment Limitations
            </div>
            <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
              <li>• Single-app cloud preview: nested generated products cannot be hosted as separate live URLs</li>
              <li>• No Docker daemon, pip, FastAPI, or pytest inside this cloud container</li>
              <li>• Free Tier daily AI quota applies (paused automatically with saved progress on limit)</li>
              <li>• Export ZIP to run full generated FastAPI/React apps locally</li>
            </ul>
          </div>
        </div>
      )}

      {error && (
        <div className="border border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 rounded-lg px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Summary Row */}
      {report && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Active AI Engine</div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {report.aiProvider.active === 'ollama'
                  ? 'Local Ollama'
                  : report.aiProvider.active === 'managed_platform'
                    ? 'Managed Platform (Optional)'
                    : 'Not Connected'}
              </span>
              {statusBadge(report.aiProvider.active === 'unavailable' ? 'unavailable' : 'ready')}
            </div>
            <p className="text-xs text-slate-500 mt-1">{report.aiProvider.reason}</p>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">System Resources</div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-slate-400" />
                {report.hardware.cpuCores} CPU · {report.hardware.totalMemoryGb} GB RAM
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {report.hardware.freeMemoryGb} GB free · Profile: <strong>{report.hardware.activeProfile.label}</strong>
            </p>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">External API Keys</div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">None Required</span>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                Zero-Key
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              No Gemini, OpenAI, Anthropic, GitHub, E2B, Daytona, or Redis keys required.
            </p>
          </div>
        </div>
      )}

      {/* Local AI Engine & Model Selection Panel (Zero API Key Form) */}
      {report && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Local Ollama Model & Execution Profile
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All role-based agents share one local model through a resource-aware inference queue.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <SecondaryButton onClick={() => void runLocalAiTest()} disabled={aiTest.loading}>
                {aiTest.loading ? 'Testing AI…' : 'Test local AI'}
              </SecondaryButton>
              <SecondaryButton onClick={() => void runExecTest()} disabled={execTest.loading}>
                {execTest.loading ? 'Testing Exec…' : 'Test execution'}
              </SecondaryButton>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">AI Provider Mode</span>
              <select
                className={inputClassName}
                value={report.aiSettings.providerMode}
                disabled={savingSettings}
                onChange={(e) => void updateAiSettings({ providerMode: e.target.value })}
              >
                <option value="auto">Auto (Prefer Local Ollama)</option>
                <option value="ollama">Local Ollama Only (Zero Keys)</option>
                <option value="managed_platform">Managed Platform (Optional)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Execution Profile</span>
              <select
                className={inputClassName}
                value={report.aiSettings.executionProfile}
                disabled={savingSettings}
                onChange={(e) => void updateAiSettings({ executionProfile: e.target.value })}
              >
                <option value="auto">Auto ({report.hardware.recommendedProfile.replace('_', ' ')})</option>
                <option value="low_memory">Low-Memory (Sequential, 4K ctx)</option>
                <option value="balanced">Balanced (Shared model, 8K ctx)</option>
                <option value="high_performance">High-Performance (2x queue, 16K ctx)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Selected Installed Model</span>
              <select
                className={inputClassName}
                value={report.ollama.selectedModel}
                disabled={savingSettings || chatModels.length === 0}
                onChange={(e) => void updateAiSettings({ selectedModel: e.target.value })}
              >
                {chatModels.length === 0 ? (
                  <option value="">No local model installed yet</option>
                ) : (
                  chatModels.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name} ({m.sizeGb} GB)
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>

          {/* Optional Authorized Model Download */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end gap-3">
            <label className="flex-1 space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Download Local Ollama Model (recommended for {report.hardware.activeProfile.label}:{' '}
                {report.hardware.activeProfile.recommendedModels.join(', ')})
              </span>
              <input
                type="text"
                className={inputClassName}
                value={pullModelInput}
                onChange={(e) => setPullModelInput(e.target.value)}
                placeholder="e.g. qwen2.5-coder:3b"
              />
            </label>
            <PrimaryButton
              onClick={() => void handlePullModel()}
              disabled={pulling || !report.ollama.reachable}
            >
              <Download className="w-3.5 h-3.5" />
              {pulling ? 'Downloading…' : 'Pull model'}
            </PrimaryButton>
          </div>

          {(aiTest.message || execTest.message) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {aiTest.message && (
                <div
                  className={`text-xs rounded-md px-3 py-2 border ${
                    aiTest.ok
                      ? 'border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-50 dark:bg-amber-950/20 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {aiTest.message}
                </div>
              )}
              {execTest.message && (
                <div
                  className={`text-xs rounded-md px-3 py-2 border ${
                    execTest.ok
                      ? 'border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300'
                      : 'border-rose-500/30 bg-rose-50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {execTest.message}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Detailed Service Diagnostics */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800">
        {loading && !report && (
          <div className="p-6 text-xs text-slate-500">Checking local infrastructure…</div>
        )}
        {report?.checks.map((item) => {
          const Icon = checkIcon(item.key);
          return (
            <div key={item.key} className="p-5 space-y-2.5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2 rounded-md bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.label}</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{item.summary}</p>
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-3">
                  {item.key === 'execution_provider' && (
                    <SecondaryButton onClick={() => void runWorkerPing()} disabled={workerProbe.loading}>
                      {workerProbe.loading ? 'Pinging…' : 'Ping worker'}
                    </SecondaryButton>
                  )}
                  {statusBadge(item.status)}
                </div>
              </div>

              {item.key === 'execution_provider' && workerProbe.message && (
                <div
                  className={`ml-11 text-xs rounded-md px-3 py-2 border ${
                    workerProbe.ok
                      ? 'border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-50 dark:bg-amber-950/20 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {workerProbe.message}
                </div>
              )}

              <ul className="ml-11 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                {item.details.map((d, idx) => (
                  <li key={idx}>• {d}</li>
                ))}
              </ul>

              {item.resolution && (
                <div className="ml-11 rounded-md border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-900/60 p-3 space-y-2">
                  <p className="text-xs text-slate-700 dark:text-slate-300">{item.resolution}</p>
                  {item.commandHint && (
                    <div className="flex items-center justify-between gap-2 bg-slate-900 text-slate-100 rounded px-3 py-2 font-mono text-[11px]">
                      <span className="truncate flex items-center gap-2">
                        <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        {item.commandHint}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyCommand(item.commandHint!)}
                        className="text-slate-300 hover:text-white shrink-0"
                        aria-label="Copy command"
                      >
                        {copiedCmd === item.commandHint ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Windows Zero-API-Key Setup Commands */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Run AutoCompany Locally on Windows (Zero API Keys)
        </h3>
        <p className="text-xs text-slate-500">
          A cloud preview cannot access your Windows <code className="font-mono">localhost:11434</code> Ollama service or
          Docker Desktop directly. Export the project and run these PowerShell scripts on your computer:
        </p>
        {[
          { label: '1. Setup (checks Ollama, Docker, DB & generates internal secrets)', cmd: 'powershell -ExecutionPolicy Bypass -File setup.ps1' },
          { label: '2. Start AutoCompany + local execution worker', cmd: 'powershell -ExecutionPolicy Bypass -File start.ps1' },
          { label: '3. Stop local services cleanly', cmd: 'powershell -ExecutionPolicy Bypass -File stop.ps1' },
        ].map((row) => (
          <div key={row.cmd} className="space-y-1">
            <div className="text-[11px] text-slate-500">{row.label}</div>
            <div className="flex items-center justify-between gap-2 bg-slate-900 text-slate-100 rounded px-3 py-2 font-mono text-[11px]">
              <span className="truncate">{row.cmd}</span>
              <button
                type="button"
                onClick={() => void copyCommand(row.cmd)}
                className="text-slate-300 hover:text-white shrink-0"
                aria-label="Copy command"
              >
                {copiedCmd === row.cmd ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
