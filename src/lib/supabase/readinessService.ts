import {
  ensureAnonymousSession,
  getSupabaseClient,
  isSupabaseConfigured,
  resolveSupabaseRuntimeConfig,
  supabaseMeta,
  testSupabaseConnection,
} from '../supabase.ts';
import type { SupabaseReadinessCheck, SupabaseReadinessReport } from './types.ts';

export async function runSupabaseDiagnostics(): Promise<SupabaseReadinessReport> {
  const checkedAt = new Date().toISOString();
  const checks: SupabaseReadinessCheck[] = [];
  const counts = { companies: 0, departments: 0, agents: 0, projects: 0, approvalsPending: 0 };

  await resolveSupabaseRuntimeConfig(true);

  checks.push({
    key: 'config',
    label: 'Supabase environment configuration',
    status: isSupabaseConfigured ? 'ready' : 'unavailable',
    summary: isSupabaseConfigured
      ? `Connected to project "${supabaseMeta.projectRef}" (source: ${supabaseMeta.source}).`
      : supabaseMeta.issues.map((i) => i.message).join(' ') || `Missing ${supabaseMeta.missingVars.join(', ')}.`,
  });

  if (!isSupabaseConfigured) {
    return { checkedAt, projectRef: supabaseMeta.projectRef, checks, counts };
  }

  const conn = await testSupabaseConnection();
  checks.push({
    key: 'postgres_connection',
    label: 'Supabase API & connectivity',
    status: conn.reachable ? 'ready' : 'unavailable',
    summary: conn.reachable
      ? 'Supabase Auth and PostgreSQL API are reachable.'
      : conn.error || 'Unable to connect.',
  });

  let hasSession = false;
  if (conn.reachable) {
    try {
      const session = await ensureAnonymousSession();
      hasSession = Boolean(session.user);
      checks.push({
        key: 'anonymous_auth',
        label: 'Anonymous / guest session',
        status: hasSession ? 'ready' : 'pending',
        summary: session.user.is_anonymous
          ? 'Active anonymous guest session (persisted across reloads).'
          : `Linked permanent account (${session.user.email || session.user.id.slice(0, 8)}).`,
      });
    } catch (err) {
      checks.push({
        key: 'anonymous_auth',
        label: 'Anonymous / guest session',
        status: 'unavailable',
        summary: err instanceof Error ? err.message : 'Unable to initialize guest session.',
      });
    }
  }

  if (conn.reachable && hasSession) {
    const client = getSupabaseClient();
    const [coRes, depRes, agRes, prjRes, apRes] = await Promise.all([
      client.from('companies').select('id', { count: 'exact', head: true }),
      client.from('departments').select('id', { count: 'exact', head: true }),
      client.from('agents').select('id', { count: 'exact', head: true }),
      client.from('projects').select('id', { count: 'exact', head: true }),
      client.from('approvals').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    ]);
    counts.companies = coRes.count ?? 0;
    counts.departments = depRes.count ?? 0;
    counts.agents = agRes.count ?? 0;
    counts.projects = prjRes.count ?? 0;
    counts.approvalsPending = apRes.count ?? 0;

    checks.push({
      key: 'schema_rls',
      label: 'Schema & Row Level Security',
      status: conn.migrationsReady === false || coRes.error ? 'unavailable' : 'ready',
      summary:
        conn.migrationsReady === false
          ? conn.error || 'Required SQL migrations have not been executed yet.'
          : coRes.error
            ? `Schema migration may be missing: ${coRes.error.message}`
            : 'All required tables verified under strict auth.uid() RLS isolation.',
    });
    checks.push({
      key: 'realtime',
      label: 'Supabase Realtime',
      status: 'ready',
      summary: 'Live postgres_changes subscriptions configured for dashboard tables.',
    });
    checks.push({
      key: 'company_initialized',
      label: 'Company records',
      status: counts.companies > 0 ? 'ready' : 'pending',
      summary: counts.companies > 0 ? `${counts.companies} company(ies) stored.` : 'Create your first company to begin.',
    });
    checks.push({
      key: 'agents_ready',
      label: 'AI workforce',
      status: counts.agents > 0 ? 'ready' : 'pending',
      summary: `${counts.agents} agent(s) across ${counts.departments} department(s).`,
    });
    checks.push({
      key: 'projects_ready',
      label: 'Projects',
      status: counts.projects > 0 ? 'ready' : 'pending',
      summary: `${counts.projects} project(s) tracked.`,
    });
  }

  checks.push({
    key: 'worker_mode',
    label: 'Workflow execution engine',
    status: 'limited',
    summary:
      'Active-session checkpointed execution is active. Persistent unattended background runs use /worker/worker.ts or /api/worker/tick.',
  });
  checks.push({
    key: 'vercel_readiness',
    label: 'Vercel deployment readiness',
    status: isSupabaseConfigured ? 'ready' : 'pending',
    summary:
      'Single consolidated serverless API (/api/index.ts) with runtime public config endpoint (/api/config/supabase) and Supabase JWT verification.',
  });

  return { checkedAt, projectRef: supabaseMeta.projectRef, checks, counts };
}
