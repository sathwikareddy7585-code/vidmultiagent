-- ==============================================================================
-- AutoCompany — Supabase Realtime Publication & Atomic Worker/Governance RPCs
-- Migration: 0002_realtime_and_worker.sql
-- Execute after 0001_initial_schema.sql.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Enable Supabase Realtime postgres_changes on live dashboard tables
-- ------------------------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'companies',
    'departments',
    'agents',
    'projects',
    'tasks',
    'workflow_executions',
    'workflow_steps',
    'messages',
    'meetings',
    'approvals',
    'notifications',
    'reports',
    'activity_logs'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 2. Atomic task claim (prevents duplicate agent execution)
-- ------------------------------------------------------------------------------
create or replace function public.claim_task_atomic(
  p_company_id text,
  p_task_id text,
  p_assignee_agent_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer := 0;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'permission denied for company %', p_company_id;
  end if;

  update public.tasks
     set status = 'in_progress',
         claimed_by_uid = auth.uid(),
         assignee_agent_id = coalesce(p_assignee_agent_id, assignee_agent_id),
         attempt_count = attempt_count + 1
   where id = p_task_id
     and company_id = p_company_id
     and status in ('pending', 'assigned', 'blocked');

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

-- ------------------------------------------------------------------------------
-- 3. Atomic workflow lease acquisition (prevents concurrent double-runs)
-- ------------------------------------------------------------------------------
create or replace function public.acquire_workflow_lease(
  p_company_id text,
  p_workflow_id text,
  p_lease_holder text,
  p_lease_seconds integer default 120
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer := 0;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'permission denied for company %', p_company_id;
  end if;

  update public.workflow_executions
     set status = 'running',
         lease_holder = p_lease_holder,
         lease_expires_at = timezone('utc', now()) + make_interval(secs => greatest(30, least(p_lease_seconds, 600)))
   where id = p_workflow_id
     and company_id = p_company_id
     and status in ('queued', 'paused', 'failed', 'running')
     and (
       lease_expires_at is null
       or lease_expires_at < timezone('utc', now())
       or lease_holder = p_lease_holder
     );

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

-- ------------------------------------------------------------------------------
-- 4. Atomic approval decision (Founder/Admin governance gate)
-- ------------------------------------------------------------------------------
create or replace function public.decide_approval_atomic(
  p_company_id text,
  p_approval_id text,
  p_status text,
  p_notes text default ''
)
returns public.approvals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.approvals;
begin
  if not public.is_company_admin(p_company_id) then
    raise exception 'only company owner or admin may decide approvals';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'invalid decision status %', p_status;
  end if;

  update public.approvals
     set status = p_status,
         decided_by_uid = auth.uid(),
         decision_notes = left(coalesce(p_notes, ''), 2000)
   where id = p_approval_id
     and company_id = p_company_id
     and status = 'pending'
   returning * into v_row;

  if not found then
    raise exception 'approval not found or already decided';
  end if;
  return v_row;
end;
$$;

-- ------------------------------------------------------------------------------
-- 5. Background worker RPC (service_role only) — leases next pending step
-- ------------------------------------------------------------------------------
create or replace function public.claim_next_workflow_step(
  p_worker_id text,
  p_lease_seconds integer default 90
)
returns public.workflow_steps
language plpgsql
security definer
set search_path = public
as $$
declare
  v_step public.workflow_steps;
begin
  select ws.*
    into v_step
    from public.workflow_steps ws
    join public.workflow_executions we on we.id = ws.workflow_id
   where we.status in ('queued', 'running')
     and ws.status in ('pending', 'failed')
     and ws.attempt_count < 3
     and (ws.lease_expires_at is null or ws.lease_expires_at < timezone('utc', now()))
   order by ws.created_at asc, ws.step_order asc
   limit 1
   for update skip locked;

  if not found then
    return null;
  end if;

  update public.workflow_steps
     set status = 'running',
         attempt_count = attempt_count + 1,
         lease_holder = p_worker_id,
         lease_expires_at = timezone('utc', now()) + make_interval(secs => greatest(30, least(p_lease_seconds, 300)))
   where id = v_step.id
   returning * into v_step;

  return v_step;
end;
$$;

-- Restrict worker RPC strictly to service_role (never executable by anon/authenticated)
revoke all on function public.claim_next_workflow_step(text, integer) from public;
revoke all on function public.claim_next_workflow_step(text, integer) from anon;
revoke all on function public.claim_next_workflow_step(text, integer) from authenticated;
grant execute on function public.claim_next_workflow_step(text, integer) to service_role;
