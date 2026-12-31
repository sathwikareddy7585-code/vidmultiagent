import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { ALL_STEP_KEYS, executeGeminiStep, type WorkflowStepKey } from '../api/_lib/aiStep.js';
import { classifyGeminiError } from '../api/_lib/http.js';
import { resolveGeminiModel } from '../api/_lib/model.js';

interface ClaimedStepRow {
  id: string;
  company_id: string;
  project_id: string;
  workflow_id: string;
  owner_id: string;
  step_key: string;
  step_order: number;
  assigned_agent: string;
  attempt_count: number;
  checkpoint: string;
}

const MAX_ATTEMPTS = 3;
const POLL_INTERVAL_MS = Math.max(1_000, Number(process.env['WORKER_POLL_INTERVAL_MS'] || 4_000));
const LEASE_SECONDS = Math.max(30, Math.min(300, Number(process.env['WORKER_LEASE_SECONDS'] || 120)));
const WORKER_ID = process.env['WORKER_ID']?.trim() || `worker-${process.pid}-${Date.now().toString(36)}`;

function isValidStepKey(value: string): value is WorkflowStepKey {
  return (ALL_STEP_KEYS as readonly string[]).includes(value);
}

function summarizeError(err: unknown, model: string): { code: string; message: string; retryable: boolean } {
  const classified = classifyGeminiError(err, model);
  return {
    code: classified.code,
    message: classified.message.slice(0, 1800),
    retryable: classified.retryable,
  };
}

async function processClaimedStep(
  supabase: SupabaseClient,
  step: ClaimedStepRow,
  geminiApiKey: string,
  model: string,
): Promise<void> {
  if (!isValidStepKey(step.step_key)) {
    await supabase
      .from('workflow_steps')
      .update({
        status: 'failed',
        error_message: `Unsupported workflow step key: ${step.step_key}`,
        lease_holder: null,
        lease_expires_at: null,
      })
      .eq('id', step.id);
    return;
  }

  const [{ data: company }, { data: project }, { data: workflow }, { data: priorSteps }] = await Promise.all([
    supabase.from('companies').select('name, industry, initial_idea, objectives').eq('id', step.company_id).maybeSingle(),
    supabase.from('projects').select('name, description').eq('id', step.project_id).maybeSingle(),
    supabase.from('workflow_executions').select('name, status, checkpoint, mode').eq('id', step.workflow_id).maybeSingle(),
    supabase
      .from('workflow_steps')
      .select('step_key, assigned_agent, checkpoint, output_json, step_order')
      .eq('workflow_id', step.workflow_id)
      .eq('status', 'completed')
      .order('step_order', { ascending: true }),
  ]);

  if (workflow?.status === 'paused' || workflow?.status === 'cancelled') {
    await supabase
      .from('workflow_steps')
      .update({
        status: workflow.status === 'cancelled' ? 'cancelled' : 'paused',
        lease_holder: null,
        lease_expires_at: null,
      })
      .eq('id', step.id);
    return;
  }

  const priorContext = (priorSteps ?? [])
    .map((ps) => {
      const summary =
        typeof ps.output_json?.summary === 'string'
          ? ps.output_json.summary
          : ps.checkpoint || '';
      return `[${ps.step_key}] (${ps.assigned_agent || 'Agent'}): ${summary}`;
    })
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 10_000);

  const instruction =
    (typeof workflow?.checkpoint?.instruction === 'string' && workflow.checkpoint.instruction.trim()) ||
    project?.description?.trim() ||
    company?.initial_idea?.trim() ||
    company?.objectives?.trim() ||
    `Execute ${step.step_key} for ${project?.name || 'project'}.`;

  try {
    const result = await executeGeminiStep({
      apiKey: geminiApiKey,
      model,
      stepKey: step.step_key,
      projectName: project?.name || workflow?.name || 'AutoCompany Initiative',
      instruction: instruction.length >= 10 ? instruction : `${instruction} (deliver complete structured output)`,
      priorContext: priorContext || undefined,
      companyName: company?.name || undefined,
      industry: company?.industry || undefined,
      actorName: step.assigned_agent || undefined,
      timeoutMs: (LEASE_SECONDS - 15) * 1000,
    });

    const summary =
      typeof result.output.summary === 'string'
        ? result.output.summary.slice(0, 7500)
        : JSON.stringify(result.output).slice(0, 7500);

    await Promise.all([
      supabase
        .from('workflow_steps')
        .update({
          status: 'completed',
          assigned_agent: result.actor,
          checkpoint: summary,
          output_json: result.output,
          duration_ms: result.durationMs,
          error_message: '',
          lease_holder: null,
          lease_expires_at: null,
        })
        .eq('id', step.id),
      supabase.from('execution_logs').insert({
        id: `log_${step.id}_${Date.now()}`,
        company_id: step.company_id,
        project_id: step.project_id,
        owner_id: step.owner_id,
        stage: step.step_key,
        actor_name: result.actor,
        level: 'info',
        message: `Completed step ${step.step_key} (${result.durationMs}ms).`,
        duration_ms: result.durationMs,
      }),
      supabase.from('usage_records').insert({
        id: `use_${step.id}_${Date.now()}`,
        company_id: step.company_id,
        owner_id: step.owner_id,
        category: 'ai_call',
        model: result.model,
        operation: `worker:${step.step_key}`,
        input_chars: instruction.length + priorContext.length,
        output_chars: summary.length,
        status: 'ok',
      }),
    ]);

    // Check remaining steps in this workflow to advance or finish execution status.
    const { data: remaining } = await supabase
      .from('workflow_steps')
      .select('id, status')
      .eq('workflow_id', step.workflow_id)
      .in('status', ['pending', 'running', 'failed']);

    const hasRemaining = (remaining ?? []).length > 0;
    await supabase
      .from('workflow_executions')
      .update({
        status: hasRemaining ? 'running' : 'completed',
        current_stage: step.step_key,
        checkpoint: {
          ...(typeof workflow?.checkpoint === 'object' && workflow.checkpoint ? workflow.checkpoint : {}),
          lastCompletedStep: step.step_key,
          lastWorkerId: WORKER_ID,
          updatedAt: new Date().toISOString(),
        },
        error_message: '',
      })
      .eq('id', step.workflow_id);

    console.log(`[worker] completed step=${step.step_key} workflow=${step.workflow_id} durationMs=${result.durationMs}`);
  } catch (err) {
    const info = summarizeError(err, model);
    const shouldRetry = info.retryable && step.attempt_count < MAX_ATTEMPTS;

    await Promise.all([
      supabase
        .from('workflow_steps')
        .update({
          status: shouldRetry ? 'pending' : 'failed',
          error_message: `[${info.code}] ${info.message}`,
          lease_holder: null,
          lease_expires_at: null,
        })
        .eq('id', step.id),
      supabase.from('execution_logs').insert({
        id: `log_${step.id}_err_${Date.now()}`,
        company_id: step.company_id,
        project_id: step.project_id,
        owner_id: step.owner_id,
        stage: step.step_key,
        actor_name: step.assigned_agent || 'Worker',
        level: shouldRetry ? 'warning' : 'error',
        message: `[${info.code}] ${info.message}${shouldRetry ? ` (retry ${step.attempt_count}/${MAX_ATTEMPTS})` : ' (terminal failure)'}`,
      }),
      supabase.from('usage_records').insert({
        id: `use_${step.id}_err_${Date.now()}`,
        company_id: step.company_id,
        owner_id: step.owner_id,
        category: 'ai_call',
        model,
        operation: `worker:${step.step_key}`,
        input_chars: instruction.length + priorContext.length,
        output_chars: 0,
        status: info.code === 'RATE_LIMITED' ? 'rate_limited' : 'failed',
      }),
    ]);

    if (!shouldRetry) {
      await supabase
        .from('workflow_executions')
        .update({
          status: 'failed',
          current_stage: step.step_key,
          error_message: `[${info.code}] ${info.message}`,
        })
        .eq('id', step.workflow_id);
    }

    console.error(
      `[worker] step=${step.step_key} attempt=${step.attempt_count}/${MAX_ATTEMPTS} retry=${shouldRetry} code=${info.code}: ${info.message}`,
    );
  }
}

async function main(): Promise<void> {
  const supabaseUrl = (process.env['SUPABASE_URL'] || process.env['VITE_SUPABASE_URL'] || '').trim();
  const serviceRoleKey = (process.env['SUPABASE_SERVICE_ROLE_KEY'] || '').trim();
  const geminiApiKey = (process.env['GEMINI_API_KEY'] || '').trim();
  const model = resolveGeminiModel();

  const missing: string[] = [];
  if (!supabaseUrl) missing.push('VITE_SUPABASE_URL (or SUPABASE_URL)');
  if (!serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!geminiApiKey) missing.push('GEMINI_API_KEY');

  if (missing.length > 0) {
    console.error(`[worker] Missing required environment variables: ${missing.join(', ')}`);
    console.error('[worker] Refusing to start without real Supabase service role and Gemini credentials.');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] Received ${signal}. Finishing current step and shutting down...`);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  console.log(`[worker] Started id=${WORKER_ID} model=${model} pollMs=${POLL_INTERVAL_MS} leaseSec=${LEASE_SECONDS}`);

  while (!stopping) {
    try {
      const { data, error } = await supabase.rpc('claim_next_workflow_step', {
        p_worker_id: WORKER_ID,
        p_lease_seconds: LEASE_SECONDS,
      });

      if (error) {
        console.error(`[worker] claim_next_workflow_step RPC error: ${error.code} ${error.message}`);
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS * 2));
        continue;
      }

      const claimed = (Array.isArray(data) ? data[0] : data) as ClaimedStepRow | null;
      if (!claimed || !claimed.id) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        continue;
      }

      await processClaimedStep(supabase, claimed, geminiApiKey, model);
    } catch (err) {
      console.error('[worker] Unexpected loop error:', err instanceof Error ? err.message : String(err));
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS * 2));
    }
  }

  console.log('[worker] Shutdown complete.');
}

void main();
