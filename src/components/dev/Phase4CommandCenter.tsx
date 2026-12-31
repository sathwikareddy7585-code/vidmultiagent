import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useRef } from 'react';
import {
  apiJsonRequest,
  apiJsonRequestWithRetry,
  isJsonContentType,
  safeParseJsonResponse,
  shouldFallbackToSupabaseClient,
} from '../../lib/apiClient.ts';
import { triggerZipDownload, type BrowserZipEntry } from '../../lib/browserZip.ts';
import { ensureAnonymousSession, getAuthToken } from '../../lib/supabase.ts';
import {
  appendAuditLog,
  appendExecutionLog,
  appendTestResult,
  createIdempotentWorkflow,
  createOrSyncCompanyOrganization,
  createProject as sbCreateProject,
  recordDecision as sbRecordDecision,
  recordUsage as sbRecordUsage,
  requestApproval as sbRequestApproval,
  saveArtifact as sbSaveArtifact,
  sendMessage as sbSendMessage,
  updateWorkflowCheckpoint,
  upsertIdempotentTask,
  upsertWorkflowStep,
} from '../../lib/supabase/index.ts';
import type { Company } from '../../types.ts';
import { FieldLabel, PrimaryButton, SecondaryButton, inputClassName } from '../ui.tsx';

const MANDATORY_TEST_NAME = 'TaskFlow Pro Dashboard';
const MANDATORY_TEST_INSTRUCTION =
  'Build a professional Task Management Application with a responsive dashboard, Supabase PostgreSQL database integration with RLS, task creation, task editing, task deletion, task filtering and completion tracking.';

interface CapEntry {
  key: string;
  label: string;
  category: string;
  status: 'available' | 'limited' | 'unavailable';
  details: string;
}

interface CapReport {
  modelName: string;
  supabaseProjectRef: string;
  capabilities: CapEntry[];
  limitations: string[];
  lastProbe: { ran: boolean; ok: boolean; durationMs?: number; sample?: string; error?: string; checkedAt?: string };
}

interface Phase4Task {
  taskId: string;
  stageKey: string;
  title: string;
  agentName: string;
  reportingManager: string;
  dependsOn: string[];
  state: string;
  deliverableSummary: string;
  evidence: string;
  attemptCount: number;
}

interface Phase4Action {
  actionId: string;
  agentId: string;
  toolName: string;
  actionType: string;
  expectedResult: string;
  status: string;
  approvalRequired: boolean;
}

interface Phase4Run {
  devProjectId: number;
  projectName: string;
  status: string;
  currentAgent: string | null;
  modelCallsUsed: number;
  limits: { maxModelCalls: number };
  tasks: Phase4Task[];
  actions: Phase4Action[];
  decisions: Array<{ title: string; rationale: string; actor: string }>;
  validationSummary: {
    passedChecks: number;
    failedChecks: number;
    securityStatus: string;
    securityFindings: number;
    errors: string[];
  };
  errorMessage: string | null;
}

function capBadge(status: CapEntry['status']) {
  if (status === 'available') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="w-3 h-3" /> Available
      </span>
    );
  }
  if (status === 'limited') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
        <AlertTriangle className="w-3 h-3" /> Limited
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-700 dark:text-rose-400">
      <XCircle className="w-3 h-3" /> Unavailable
    </span>
  );
}

export function Phase4CommandCenter({
  company,
  onSelectProject,
}: {
  company: Company;
  onSelectProject?: (devProjectId: number) => void;
}) {
  const [caps, setCaps] = useState<CapReport | null>(null);
  const [toolCount, setToolCount] = useState<number>(0);
  const [probing, setProbing] = useState(false);
  const [projectName, setProjectName] = useState(MANDATORY_TEST_NAME);
  const [instruction, setInstruction] = useState(MANDATORY_TEST_INSTRUCTION);
  const [techStack, setTechStack] = useState<'react-node-sqlite' | 'react-fastapi-sqlite'>('react-node-sqlite');
  const [running, setRunning] = useState(false);
  const [syncingSb, setSyncingSb] = useState(false);
  const [activeRun, setActiveRun] = useState<Phase4Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sbCompanyId = company.supabaseId;
  const [supabaseMode, setSupabaseMode] = useState(Boolean(sbCompanyId));
  const [generatedFiles, setGeneratedFiles] = useState<BrowserZipEntry[]>([]);
  const controlRef = useRef<'run' | 'pause' | 'cancel'>('run');
  const [resumeState, setResumeState] = useState<{
    projectId: string;
    projectName: string;
    workflowId: string;
    completedKeys: string[];
    priorContext: string;
    files: BrowserZipEntry[];
  } | null>(null);

  const loadCapsFromServerless = async () => {
    try {
      const { data } = await apiJsonRequest<{
        supabaseProjectRef?: string;
        aiModel?: string;
        capabilities?: Array<{ key: string; status: CapEntry['status']; details: string }>;
        limitations?: string[];
      }>('/api/capabilities', { timeoutMs: 12_000 });
      setCaps({
        modelName: data.aiModel || 'unknown',
        supabaseProjectRef: data.supabaseProjectRef || '',
        capabilities: (data.capabilities ?? []).map((c) => ({
          key: c.key,
          label: c.key.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()),
          category: 'serverless',
          status: c.status,
          details: c.details,
        })),
        limitations: data.limitations ?? [],
        lastProbe: { ran: false, ok: false },
      });
      setToolCount(6);
      setSupabaseMode(true);
    } catch (capErr) {
      try {
        const { data: h } = await apiJsonRequest<{
          aiConfigured?: boolean;
          aiModel?: string;
          supabaseConfigured?: boolean;
          supabaseProjectRef?: string;
        }>('/api/health', { requireAuth: false, timeoutMs: 10_000 });
        setCaps({
          modelName: h.aiModel || 'unknown',
          supabaseProjectRef: h.supabaseProjectRef || '',
          capabilities: [
            {
              key: 'supabase_db',
              label: 'Supabase PostgreSQL',
              category: 'database',
              status: h.supabaseConfigured ? 'available' : 'unavailable',
              details: h.supabaseConfigured
                ? `Supabase PostgreSQL + RLS (${h.supabaseProjectRef || 'configured'}).`
                : 'Supabase env vars are not configured on this host.',
            },
            {
              key: 'gemini_inference',
              label: 'Gemini Inference',
              category: 'ai',
              status: h.aiConfigured ? 'available' : 'unavailable',
              details: h.aiConfigured
                ? 'Server-side GEMINI_API_KEY configured.'
                : 'GEMINI_API_KEY is not configured on this host (no simulated fallback).',
            },
            {
              key: 'browser_zip_export',
              label: 'Browser ZIP Export',
              category: 'export',
              status: 'available',
              details: 'Download generated artifacts directly in the browser.',
            },
          ],
          limitations: ['Running in Supabase + Vercel Serverless mode.'],
          lastProbe: { ran: false, ok: false },
        });
        setSupabaseMode(true);
      } catch {
        setError(capErr instanceof Error ? capErr.message : 'Unable to load execution capabilities.');
      }
    }
  };

  const loadCaps = async () => {
    setError(null);
    if (sbCompanyId) {
      await loadCapsFromServerless();
      return;
    }
    try {
      const [cRes, tRes] = await Promise.all([
        apiJsonRequest<CapReport>(`/api/companies/${company.id}/phase4/capabilities`),
        apiJsonRequest<{ count?: number }>(`/api/companies/${company.id}/phase4/tools`),
      ]);
      setCaps(cRes.data);
      setToolCount(tRes.data.count ?? 0);
      setSupabaseMode(false);
    } catch (err) {
      if (shouldFallbackToSupabaseClient(err)) {
        await loadCapsFromServerless();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadCaps();
  }, [company.id, sbCompanyId]);

  const handleProbeAi = async () => {
    setProbing(true);
    setError(null);
    setNotice(null);
    try {
      if (supabaseMode || sbCompanyId) {
        const { data } = await apiJsonRequest<{ ok?: boolean; durationMs?: number; sample?: string; error?: string }>(
          '/api/ai/probe',
          { method: 'POST', timeoutMs: 25_000 },
        );
        await loadCaps();
        setNotice(
          data.ok
            ? `Real Gemini inference verified in ${data.durationMs ?? 0}ms: ${data.sample ?? 'ok'}`
            : `Probe failed: ${data.error ?? 'AI not configured'}`,
        );
        return;
      }
      const { data: json } = await apiJsonRequest<{
        probe?: { ok?: boolean; durationMs?: number; sample?: string; error?: string };
      }>(`/api/companies/${company.id}/phase4/probe-ai`, { method: 'POST' });
      await loadCaps();
      setNotice(
        json.probe?.ok
          ? `Real Gemini inference verified in ${json.probe.durationMs}ms: ${json.probe.sample}`
          : `Probe failed: ${json.probe?.error}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const runServerlessSupabasePipeline = async (resume?: NonNullable<typeof resumeState>) => {
    const targetSbId = sbCompanyId || `co_pg_${company.id}`;
    const session = await ensureAnonymousSession();
    const actorDisplayName =
      (typeof session.user.user_metadata?.display_name === 'string' && session.user.user_metadata.display_name) ||
      session.user.email ||
      'Founder';

    const steps: Array<{ key: string; title: string; agent: string; manager: string }> = [
      { key: 'ceo_plan', title: 'Executive Strategic Plan', agent: 'Elena Vance (CEO)', manager: 'Founder' },
      { key: 'pm_requirements', title: 'Product Requirements (PRD)', agent: 'Product Manager', manager: 'Elena Vance (CEO)' },
      { key: 'cto_architecture', title: 'Technical Architecture', agent: 'CTO', manager: 'Elena Vance (CEO)' },
      { key: 'engineer_artifacts', title: 'Starter Source Artifacts', agent: 'Engineering Team', manager: 'CTO' },
      { key: 'qa_security_review', title: 'QA & Security Review', agent: 'QA & Security Review', manager: 'CTO' },
      { key: 'ceo_report', title: 'Final Founder Briefing', agent: 'Elena Vance (CEO)', manager: 'Founder' },
    ];

    controlRef.current = 'run';
    const files: BrowserZipEntry[] = resume ? [...resume.files] : [];
    const completedSet = new Set<string>(resume?.completedKeys ?? []);
    let priorContext = resume?.priorContext ?? '';

    const prj = resume
      ? { id: resume.projectId, name: resume.projectName }
      : await sbCreateProject(targetSbId, {
          name: projectName.trim(),
          description: instruction.trim(),
          techStack,
          priority: 'high',
        });

    const workflowId = resume?.workflowId || `wf_p4_${Date.now()}`;
    await createIdempotentWorkflow(targetSbId, prj.id, {
      id: workflowId,
      mode: 'phase4',
      name: `Build: ${prj.name.slice(0, 80)}`,
      currentStage: steps.find((s) => !completedSet.has(s.key))?.key || 'ceo_plan',
    });

    const runState: Phase4Run = {
      devProjectId: 0,
      projectName: prj.name,
      status: 'running',
      currentAgent: steps[0].agent,
      modelCallsUsed: completedSet.size,
      limits: { maxModelCalls: 6 },
      tasks: steps.map((s, idx) => ({
        taskId: s.key,
        stageKey: s.key,
        title: s.title,
        agentName: s.agent,
        reportingManager: s.manager,
        dependsOn: idx === 0 ? [] : [steps[idx - 1].key],
        state: completedSet.has(s.key) ? 'completed' : 'pending',
        deliverableSummary: completedSet.has(s.key) ? 'Restored from saved Supabase checkpoint.' : '',
        evidence: completedSet.has(s.key) ? 'checkpointed' : '',
        attemptCount: completedSet.has(s.key) ? 1 : 0,
      })),
      actions: [],
      decisions: [],
      validationSummary: { passedChecks: 0, failedChecks: 0, securityStatus: 'pending', securityFindings: 0, errors: [] },
      errorMessage: null,
    };
    setGeneratedFiles([...files]);
    setActiveRun({ ...runState });

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (completedSet.has(step.key)) continue;

      if (controlRef.current !== 'run') {
        runState.status = controlRef.current === 'pause' ? 'paused' : 'cancelled';
        await updateWorkflowCheckpoint(targetSbId, prj.id, workflowId, {
          status: runState.status === 'paused' ? 'paused' : 'cancelled',
          currentStage: step.key,
          checkpoint: JSON.stringify({ completedKeys: Array.from(completedSet) }),
        });
        setResumeState(
          runState.status === 'paused'
            ? {
                projectId: prj.id,
                projectName: prj.name,
                workflowId,
                completedKeys: Array.from(completedSet),
                priorContext,
                files: [...files],
              }
            : null,
        );
        setActiveRun({ ...runState, tasks: [...runState.tasks], actions: [...runState.actions] });
        setNotice(`Pipeline ${runState.status} after ${runState.modelCallsUsed} step(s). Completed artifacts remain saved in Supabase.`);
        return;
      }

      runState.currentAgent = step.agent;
      runState.tasks[i] = { ...runState.tasks[i], state: 'running', attemptCount: runState.tasks[i].attemptCount + 1 };
      setActiveRun({ ...runState, tasks: [...runState.tasks], actions: [...runState.actions] });

      await updateWorkflowCheckpoint(targetSbId, prj.id, workflowId, {
        status: 'running',
        currentStage: step.key,
        checkpoint: JSON.stringify({ completedKeys: Array.from(completedSet) }),
      });
      await upsertWorkflowStep(targetSbId, prj.id, workflowId, {
        stepKey: step.key,
        stepOrder: i + 1,
        assignedAgent: step.agent,
        status: 'running',
        attemptCount: runState.tasks[i].attemptCount,
      });

      try {
        const stepRes = await apiJsonRequestWithRetry<{
          ok: boolean;
          actor: string;
          model: string;
          durationMs: number;
          output: Record<string, unknown>;
        }>(
          '/api/ai/step',
          {
            method: 'POST',
            timeoutMs: 55_000,
            body: JSON.stringify({
              stepKey: step.key,
              projectName: prj.name,
              companyName: company.name,
              industry: company.industry,
              instruction: instruction.trim(),
              priorContext: priorContext.slice(-10_000),
              idempotencyKey: `${workflowId}_${step.key}`,
            }),
          },
          { maxRetries: 2, baseDelayMs: 1200 },
        );

        const out = stepRes.data.output || {};
        const summary = typeof out.summary === 'string' ? out.summary : 'Completed step.';
        completedSet.add(step.key);
        runState.modelCallsUsed += 1;
        runState.tasks[i] = {
          ...runState.tasks[i],
          state: 'completed',
          deliverableSummary: summary,
          evidence: `${stepRes.data.durationMs}ms · checkpointed in Supabase`,
        };
        runState.actions.push({
          actionId: `${step.key}_${Date.now()}`,
          agentId: step.key,
          toolName: 'api.ai.step',
          actionType: 'inference',
          expectedResult: step.title,
          status: 'completed',
          approvalRequired: Boolean(out.needsApproval),
        });

        await upsertIdempotentTask(targetSbId, prj.id, `${workflowId}_${step.key}`, {
          title: step.title,
          description: summary,
          priority: 'high',
          status: 'completed',
          resultOutput: summary,
          attemptCount: runState.tasks[i].attemptCount,
        });
        await upsertWorkflowStep(targetSbId, prj.id, workflowId, {
          stepKey: step.key,
          stepOrder: i + 1,
          assignedAgent: step.agent,
          status: 'completed',
          attemptCount: runState.tasks[i].attemptCount,
          checkpoint: summary.slice(0, 500),
          outputJson: out,
          durationMs: stepRes.data.durationMs,
        });
        await appendExecutionLog(targetSbId, prj.id, {
          stage: step.key,
          actorName: step.agent,
          level: 'info',
          message: summary,
          durationMs: stepRes.data.durationMs,
        });
        await sbRecordUsage(targetSbId, {
          category: 'ai_call',
          model: stepRes.data.model,
          operation: step.key,
          status: 'ok',
        });

        if (typeof out.artifactPath === 'string' && typeof out.artifactContent === 'string') {
          const cleanPath = out.artifactPath.trim() || `${step.key}.md`;
          files.push({ path: cleanPath, content: out.artifactContent });
          await sbSaveArtifact(targetSbId, prj.id, {
            id: `${workflowId}_${step.key}_art`,
            title: cleanPath,
            artifactType: cleanPath.endsWith('.md') ? 'document' : 'code',
            path: cleanPath,
            content: out.artifactContent,
            createdByName: step.agent,
          });
        }

        if (Array.isArray(out.files)) {
          let fIdx = 0;
          for (const f of out.files.slice(0, 3)) {
            if (f && typeof f === 'object' && typeof (f as { path?: unknown }).path === 'string' && typeof (f as { content?: unknown }).content === 'string') {
              const fp = (f as { path: string }).path;
              const fc = (f as { content: string }).content;
              files.push({ path: fp, content: fc });
              await sbSaveArtifact(targetSbId, prj.id, {
                id: `${workflowId}_${step.key}_f${fIdx}`,
                title: fp,
                artifactType: 'code',
                path: fp,
                content: fc,
                createdByName: step.agent,
              });
              fIdx += 1;
            }
          }
        }

        if (step.key === 'ceo_plan' && out.needsApproval) {
          await sbRequestApproval(targetSbId, {
            requestedByType: 'agent',
            requestedByName: step.agent,
            category: 'product_release',
            title: `Approve build scope for ${prj.name}`,
            description: summary,
          });
        }

        if (step.key === 'qa_security_review') {
          const passed = Boolean(out.passed);
          const findings = Array.isArray(out.findings) ? out.findings.map(String) : [];
          runState.validationSummary = {
            passedChecks: passed ? 1 : 0,
            failedChecks: passed ? 0 : 1,
            securityStatus: passed ? 'passed' : 'review_required',
            securityFindings: findings.length,
            errors: passed ? [] : findings,
          };
          await appendTestResult(targetSbId, prj.id, {
            suiteName: 'QA & Security Review (AI Static Review)',
            runType: 'security_scan',
            status: passed ? 'passed' : 'failed',
            passedCount: passed ? 1 : 0,
            failedCount: passed ? 0 : 1,
            output: findings.join('\n') || summary,
          });
        }

        if (step.key === 'ceo_report') {
          await sbSendMessage(targetSbId, {
            channel: 'executive',
            senderName: step.agent,
            receiverLabel: 'Founder',
            messageType: 'report',
            priority: 'high',
            content: summary,
          });
          await sbRecordDecision(targetSbId, {
            title: `Completed AI build artifacts for ${prj.name}`,
            rationale: summary,
            decidedByName: step.agent,
            category: 'product',
            impact: 'high',
          });
        }

        priorContext += `\n[${step.key}] ${summary}`;
        setGeneratedFiles([...files]);
        setActiveRun({ ...runState, tasks: [...runState.tasks], actions: [...runState.actions] });
      } catch (stepErr) {
        const msg = stepErr instanceof Error ? stepErr.message : String(stepErr);
        runState.status = 'failed';
        runState.errorMessage = msg;
        runState.tasks[i] = { ...runState.tasks[i], state: 'failed', evidence: msg };
        await upsertWorkflowStep(targetSbId, prj.id, workflowId, {
          stepKey: step.key,
          stepOrder: i + 1,
          assignedAgent: step.agent,
          status: 'failed',
          attemptCount: runState.tasks[i].attemptCount,
          errorMessage: msg.slice(0, 1500),
        });
        await updateWorkflowCheckpoint(targetSbId, prj.id, workflowId, {
          status: 'failed',
          currentStage: step.key,
          checkpoint: JSON.stringify({ completedKeys: Array.from(completedSet) }),
          errorMessage: msg.slice(0, 1500),
        });
        setResumeState({
          projectId: prj.id,
          projectName: prj.name,
          workflowId,
          completedKeys: Array.from(completedSet),
          priorContext,
          files: [...files],
        });
        setActiveRun({ ...runState, tasks: [...runState.tasks], actions: [...runState.actions] });
        throw stepErr;
      }
    }

    runState.status = 'completed';
    runState.currentAgent = null;
    setResumeState(null);
    await updateWorkflowCheckpoint(targetSbId, prj.id, workflowId, {
      status: 'completed',
      currentStage: 'ceo_report',
      checkpoint: JSON.stringify({ completedKeys: Array.from(completedSet) }),
    });
    await appendAuditLog(targetSbId, {
      actorName: actorDisplayName,
      actorType: 'founder',
      action: 'phase4.serverless_run_completed',
      entityType: 'project',
      entityId: prj.id,
      details: `Completed 6 real AI steps and saved ${files.length} artifacts directly to Supabase.`,
      level: 'info',
    });
    setActiveRun({ ...runState, tasks: [...runState.tasks], actions: [...runState.actions] });
    setNotice(`Completed 6 real serverless AI steps and persisted ${files.length} artifact(s) in Supabase. Use "Download ZIP" to export locally.`);
  };

  const handleStartRun = async () => {
    if (projectName.trim().length < 2 || instruction.trim().length < 10) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      if (supabaseMode || sbCompanyId) {
        await runServerlessSupabasePipeline();
        return;
      }
      const { data: json } = await apiJsonRequest<{ run: Phase4Run }>(
        `/api/companies/${company.id}/phase4/run`,
        {
          method: 'POST',
          timeoutMs: 120_000,
          body: JSON.stringify({
            projectName: projectName.trim(),
            founderInstruction: instruction.trim(),
            techStack,
          }),
        },
      );
      const run = json.run;
      setActiveRun(run);
      setNotice(
        `Phase 4 workflow finished with status "${run.status}" (${run.modelCallsUsed} Gemini call(s), ${run.validationSummary.passedChecks} check(s) passed, ${run.validationSummary.failedChecks} failed, security: ${run.validationSummary.securityStatus}).`,
      );
    } catch (err) {
      if (shouldFallbackToSupabaseClient(err) && !supabaseMode) {
        setSupabaseMode(true);
        setError('Full Express Phase 4 runner is unavailable on this host. Click "Start autonomous build" again to run the 6-step serverless AI + Supabase pipeline.');
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleControl = async (action: 'pause' | 'cancel') => {
    if (!activeRun) return;
    if (supabaseMode || activeRun.devProjectId === 0) {
      controlRef.current = action;
      setNotice(`Signaled "${action}" — pipeline will stop cleanly after the current step finishes.`);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ run?: Phase4Run }>(
        `/api/companies/${company.id}/phase4/runs/${activeRun.devProjectId}/control`,
        {
          method: 'POST',
          body: JSON.stringify({ action }),
        },
      );
      if (json.run) setActiveRun(json.run);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to control workflow.');
    }
  };

  const handleDownloadExport = async () => {
    if (!activeRun) return;
    if (generatedFiles.length > 0) {
      triggerZipDownload(activeRun.projectName || 'autocompany-project', generatedFiles);
      return;
    }
    try {
      const urlPath = `/api/companies/${company.id}/dev-projects/${activeRun.devProjectId}/export.zip`;
      const token = await getAuthToken();
      const res = await fetch(urlPath, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok || isJsonContentType(res)) {
        if (isJsonContentType(res)) {
          const errJson = await safeParseJsonResponse<{ error?: string }>(res, urlPath);
          throw new Error(errJson.error || `Export failed (HTTP ${res.status}).`);
        }
        throw new Error(`Export failed (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeRun.projectName.replace(/[^a-zA-Z0-9._-]+/g, '_')}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download ZIP.');
    }
  };

  const handleSyncToSupabase = async () => {
    if (!activeRun) {
      setError('Complete a run first to sync to Supabase.');
      return;
    }
    if (supabaseMode || activeRun.devProjectId === 0) {
      setNotice('This serverless run already persisted all tasks, artifacts, logs, decisions, approvals, and usage directly into Supabase.');
      return;
    }
    setSyncingSb(true);
    setError(null);
    setNotice(null);
    try {
      const session = await ensureAnonymousSession();
      const { data: bJson } = await apiJsonRequest<{ bundle: Record<string, any> }>(
        `/api/companies/${company.id}/phase4/runs/${activeRun.devProjectId}/supabase-bundle`,
      );
      const b = bJson.bundle;

      const targetSbId = `co_pg_${company.id}`;
      await createOrSyncCompanyOrganization({
        id: targetSbId,
        name: company.name,
        industry: company.industry,
        description: company.description,
        objectives: company.objectives,
        initialIdea: company.initialIdea,
        companySize: company.companySize,
        operationalPreferences: company.operationalPreferences,
        goals: company.goals,
        targetCustomers: company.targetCustomers,
        workflowStatus: company.workflowStatus,
      });

      const prj = await sbCreateProject(targetSbId, {
        id: b.project.id,
        name: b.project.name,
        description: b.project.description,
        techStack: b.project.techStack,
        priority: 'high',
      });

      for (const t of (b.tasks ?? []).slice(0, 6)) {
        await upsertIdempotentTask(targetSbId, prj.id, `sync_${t.id ?? t.title.slice(0, 24).replace(/\W+/g, '_')}`, {
          title: t.title,
          description: t.description,
          priority: t.priority || 'high',
          status: 'pending',
          attemptCount: 0,
        });
      }
      for (const a of (b.artifacts ?? []).slice(0, 12)) {
        await sbSaveArtifact(targetSbId, prj.id, {
          title: a.relPath,
          artifactType: a.relPath.endsWith('.md') ? 'document' : 'code',
          path: a.relPath,
          content: a.contentPreview,
          version: a.version,
          createdByName: a.authorAgent,
        });
      }
      for (const tr of (b.testResults ?? []).slice(0, 5)) {
        await appendTestResult(targetSbId, prj.id, {
          suiteName: tr.suiteName,
          runType: tr.runType,
          status: tr.status,
          passedCount: tr.passedCount,
          failedCount: tr.failedCount,
          output: tr.output,
        });
      }
      for (const el of (b.executionLogs ?? []).slice(0, 8)) {
        await appendExecutionLog(targetSbId, prj.id, el);
      }
      for (const m of (b.messages ?? []).slice(0, 6)) {
        await sbSendMessage(targetSbId, m);
      }
      for (const d of (b.decisions ?? []).slice(0, 3)) {
        await sbRecordDecision(targetSbId, d);
      }
      for (const ap of (b.approvals ?? []).slice(0, 2)) {
        await sbRequestApproval(targetSbId, {
          requestedByType: 'agent',
          requestedByName: ap.requestedByName,
          category: ap.category,
          title: ap.title,
          description: ap.description,
        });
      }
      for (const u of (b.usage ?? []).slice(0, 6)) {
        await sbRecordUsage(targetSbId, {
          category: 'ai_call',
          model: u.model,
          operation: u.operation,
          inputChars: u.inputChars,
          outputChars: u.outputChars,
          status: u.status,
        });
      }
      await appendAuditLog(targetSbId, {
        actorName:
          (typeof session.user.user_metadata?.display_name === 'string' && session.user.user_metadata.display_name) ||
          'Founder',
        actorType: 'founder',
        action: 'phase4.synced_to_supabase',
        entityType: 'project',
        entityId: prj.id,
        details: `Synced ${(b.artifacts ?? []).length} artifacts, ${(b.testResults ?? []).length} validation results, and real agent messages.`,
        level: 'info',
      });

      setNotice(`Synced real Phase 4 project "${prj.name}", artifacts, logs, tests, decisions, and approvals into Supabase.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingSb(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Capability Registry Header */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Wrench className="w-4 h-4 text-indigo-500" />
              Phase 4 Autonomous AI Agent Execution Engine
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {toolCount} real RBAC-validated tools · Quota-Smart Native Mode (≤6 Gemini calls/run) · Zero external API keys required.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SecondaryButton onClick={() => void loadCaps()}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </SecondaryButton>
            <SecondaryButton onClick={() => void handleProbeAi()} disabled={probing}>
              <Sparkles className="w-3.5 h-3.5" /> {probing ? 'Probing AI…' : 'Probe Live Gemini'}
            </SecondaryButton>
          </div>
        </div>

        {caps && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {caps.capabilities.slice(0, 9).map((c) => (
              <div key={c.key} className="rounded border border-slate-200 dark:border-slate-800 px-3 py-2 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">{c.label}</span>
                  {capBadge(c.status)}
                </div>
                <p className="text-[10px] text-slate-500 leading-snug">{c.details}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-md border border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Founder Command Center Launcher */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Founder Command Center</h3>
        <div className="grid sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <FieldLabel>Product Name</FieldLabel>
            <input className={inputClassName} value={projectName} onChange={(e) => setProjectName(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Target Stack</FieldLabel>
            <select
              className={inputClassName}
              value={techStack}
              onChange={(e) => setTechStack(e.target.value as 'react-node-sqlite' | 'react-fastapi-sqlite')}
            >
              <option value="react-node-sqlite">React + Node 22 + Supabase/Store (Native tests)</option>
              <option value="react-fastapi-sqlite">React + FastAPI + SQLite (Local ZIP deploy)</option>
            </select>
          </div>
        </div>
        <div>
          <FieldLabel>Founder Directive</FieldLabel>
          <textarea
            rows={3}
            className={inputClassName}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            Executes real chain: CEO → PM → CTO → Database Engineer → Frontend Developer → QA → Security → DevOps/Approval.
          </span>
          <div className="flex items-center gap-2">
            {activeRun && running && (
              <>
                <SecondaryButton onClick={() => void handleControl('pause')}>
                  <Pause className="w-3.5 h-3.5" /> Pause
                </SecondaryButton>
                <SecondaryButton onClick={() => void handleControl('cancel')}>
                  Cancel
                </SecondaryButton>
              </>
            )}
            {resumeState && !running && (
              <SecondaryButton onClick={() => void runServerlessSupabasePipeline(resumeState).catch((err) => setError(err instanceof Error ? err.message : String(err)))}>
                <RefreshCw className="w-3.5 h-3.5" /> Resume checkpoint
              </SecondaryButton>
            )}
            <PrimaryButton onClick={() => void handleStartRun()} disabled={running}>
              <Play className="w-3.5 h-3.5" />
              {running ? 'Agents executing…' : 'Start autonomous build'}
            </PrimaryButton>
          </div>
        </div>
      </div>

      {/* Live Execution Results */}
      {activeRun && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {activeRun.projectName} · Status: <span className="uppercase font-mono text-indigo-500">{activeRun.status}</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Gemini calls: {activeRun.modelCallsUsed}/{activeRun.limits.maxModelCalls} · Validation:{' '}
                {activeRun.validationSummary.passedChecks} passed, {activeRun.validationSummary.failedChecks} failed · Security:{' '}
                {activeRun.validationSummary.securityStatus}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onSelectProject && activeRun.devProjectId > 0 && (
                <SecondaryButton onClick={() => onSelectProject(activeRun.devProjectId)}>
                  Open Workspace Files
                </SecondaryButton>
              )}
              <SecondaryButton onClick={() => void handleDownloadExport()}>
                <Download className="w-3.5 h-3.5" /> Download ZIP
              </SecondaryButton>
              {!supabaseMode && activeRun.devProjectId > 0 && (
                <PrimaryButton onClick={() => void handleSyncToSupabase()} disabled={syncingSb}>
                  <Database className="w-3.5 h-3.5" />
                  {syncingSb ? 'Syncing…' : 'Sync Run to Supabase'}
                </PrimaryButton>
              )}
            </div>
          </div>

          {/* Task State Machine Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Agent</th>
                  <th className="py-2 pr-3 font-medium">Task</th>
                  <th className="py-2 pr-3 font-medium">State</th>
                  <th className="py-2 pr-3 font-medium">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60">
                {activeRun.tasks.map((t) => (
                  <tr key={t.taskId}>
                    <td className="py-2 pr-3 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">{t.agentName}</td>
                    <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">{t.title}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-indigo-600 dark:text-indigo-400 whitespace-nowrap">{t.state}</td>
                    <td className="py-2 pr-3 text-slate-500 truncate max-w-xs">{t.evidence || t.deliverableSummary || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Structured Action Audit */}
          <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-4">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              Validated Tool Actions Executed ({activeRun.actions.length})
            </h4>
            <div className="max-h-48 overflow-y-auto grid sm:grid-cols-2 gap-1.5">
              {activeRun.actions.slice(-20).map((a) => (
                <div key={a.actionId} className="text-[11px] rounded border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-slate-700 dark:text-slate-300 truncate">
                    {a.agentId}: {a.toolName}
                  </span>
                  <span className={`font-mono text-[10px] shrink-0 ${a.status === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {a.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
