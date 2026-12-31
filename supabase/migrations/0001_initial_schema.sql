-- ==============================================================================
-- AutoCompany — Supabase PostgreSQL Initial Schema & Hardened RLS Policies
-- Migration: 0001_initial_schema.sql
-- Execute in Supabase SQL Editor (or via `supabase db push`).
-- ==============================================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------------------
-- 1. Utility trigger for updated_at timestamps
-- ------------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

-- ------------------------------------------------------------------------------
-- 2. Profiles (maps 1:1 to auth.users, including anonymous guest sessions)
-- ------------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text not null default 'Founder' check (char_length(display_name) <= 120),
  photo_url text check (photo_url is null or char_length(photo_url) <= 500),
  role text not null default 'founder' check (role in ('founder', 'member')),
  theme text not null default 'dark' check (theme in ('dark', 'light')),
  is_anonymous boolean not null default true,
  default_company_id text,
  active_company_id text,
  account_status text not null default 'active' check (account_status in ('active', 'suspended')),
  email_verified boolean not null default false,
  last_login_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- ------------------------------------------------------------------------------
-- 3. Companies & Membership
-- ------------------------------------------------------------------------------
create table if not exists public.companies (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  industry text not null check (char_length(industry) between 2 and 100),
  description text default '' check (char_length(description) <= 2000),
  objectives text default '' check (char_length(objectives) <= 2000),
  initial_idea text default '' check (char_length(initial_idea) <= 4000),
  company_size text default 'Startup (15-40 Agents)' check (char_length(company_size) <= 80),
  operational_preferences text default 'Balanced Governance (Founder approves budgets & outreach)' check (char_length(operational_preferences) <= 160),
  goals text default '' check (char_length(goals) <= 1000),
  target_customers text default '' check (char_length(target_customers) <= 1000),
  workflow_status text not null default 'active' check (workflow_status in ('active', 'paused')),
  ceo_strategic_plan text default '' check (char_length(ceo_strategic_plan) <= 16000),
  initialized boolean not null default false,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_companies_owner_id on public.companies(owner_id);

create table if not exists public.company_members (
  company_id text not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null default 'Founder' check (char_length(display_name) <= 120),
  role text not null default 'founder' check (role in ('founder', 'admin', 'manager', 'member', 'viewer')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (company_id, user_id)
);
create index if not exists idx_company_members_user_id on public.company_members(user_id);

-- Authorization helper (used by all private-table RLS policies)
create or replace function public.is_company_member(target_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.companies c
    where c.id = target_company_id
      and c.owner_id = auth.uid()
  ) or exists (
    select 1
    from public.company_members cm
    where cm.company_id = target_company_id
      and cm.user_id = auth.uid()
      and cm.status = 'active'
  );
$$;

create or replace function public.is_company_admin(target_company_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.companies c
    where c.id = target_company_id
      and c.owner_id = auth.uid()
  ) or exists (
    select 1
    from public.company_members cm
    where cm.company_id = target_company_id
      and cm.user_id = auth.uid()
      and cm.status = 'active'
      and cm.role in ('founder', 'admin')
  );
$$;

-- ------------------------------------------------------------------------------
-- 4. Organizational Structure (Departments, CEO, Heads, Leads, AI Employees)
-- ------------------------------------------------------------------------------
create table if not exists public.departments (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 120),
  slug text not null check (char_length(slug) <= 80),
  code text not null check (char_length(code) <= 16),
  description text default '' check (char_length(description) <= 1500),
  objectives text default '' check (char_length(objectives) <= 1500),
  head_agent_id text,
  team_lead_agent_id text,
  budget_allocated numeric(14, 2) not null default 0 check (budget_allocated >= 0),
  kpi_summary text default '' check (char_length(kpi_summary) <= 1000),
  status text not null default 'active' check (status in ('active', 'paused')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, slug)
);
create index if not exists idx_departments_company_id on public.departments(company_id);

create table if not exists public.agents (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  employee_code text not null check (char_length(employee_code) <= 32),
  name text not null check (char_length(name) <= 120),
  designation text not null check (char_length(designation) <= 120),
  tier text not null check (tier in ('founder', 'ceo', 'executive', 'head', 'lead', 'employee')),
  manager_agent_id text references public.agents(id) on delete set null,
  responsibilities text default '' check (char_length(responsibilities) <= 2000),
  skills text[] not null default '{}'::text[],
  system_prompt text default '' check (char_length(system_prompt) <= 8000),
  status text not null default 'active' check (status in ('active', 'inactive', 'busy')),
  current_task_summary text default '' check (char_length(current_task_summary) <= 500),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, employee_code)
);
create index if not exists idx_agents_company_id on public.agents(company_id);
create index if not exists idx_agents_department_id on public.agents(department_id);
create index if not exists idx_agents_tier on public.agents(company_id, tier);

create table if not exists public.agent_sessions (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  agent_id text references public.agents(id) on delete cascade,
  agent_name text not null check (char_length(agent_name) <= 120),
  status text not null default 'idle' check (status in ('idle', 'running', 'waiting', 'completed', 'failed')),
  current_task text default '' check (char_length(current_task) <= 500),
  last_output_preview text default '' check (char_length(last_output_preview) <= 2000),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_agent_sessions_company_id on public.agent_sessions(company_id);

create table if not exists public.company_policies (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  policy_key text not null check (char_length(policy_key) <= 80),
  title text not null check (char_length(title) <= 160),
  description text default '' check (char_length(description) <= 2000),
  requires_approval boolean not null default true,
  threshold_amount numeric(14, 2),
  enabled boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, policy_key)
);

create table if not exists public.company_settings (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  setting_key text not null check (char_length(setting_key) <= 80),
  setting_value jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, setting_key)
);

-- ------------------------------------------------------------------------------
-- 5. Projects, Requirements, Milestones, Reviews & Tasks
-- ------------------------------------------------------------------------------
create table if not exists public.projects (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  owner_agent_id text references public.agents(id) on delete set null,
  name text not null check (char_length(name) <= 140),
  description text default '' check (char_length(description) <= 4000),
  tech_stack text default '' check (char_length(tech_stack) <= 200),
  status text not null default 'planned' check (status in ('planned', 'active', 'paused', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high', 'critical')),
  progress integer not null default 0 check (progress between 0 and 100),
  current_stage text default 'initialized' check (char_length(current_stage) <= 120),
  target_date date,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_projects_company_id on public.projects(company_id);

create table if not exists public.project_requirements (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  description text default '' check (char_length(description) <= 4000),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high', 'critical')),
  status text not null default 'proposed' check (status in ('proposed', 'approved', 'in_progress', 'done', 'deferred')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_project_reqs_project on public.project_requirements(project_id);

create table if not exists public.project_milestones (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'completed', 'blocked')),
  progress integer not null default 0 check (progress between 0 and 100),
  target_date date,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_project_milestones_project on public.project_milestones(project_id);

create table if not exists public.project_reviews (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  reviewer_name text not null check (char_length(reviewer_name) <= 120),
  review_type text not null default 'qa' check (review_type in ('qa', 'security', 'architecture', 'executive')),
  verdict text not null check (verdict in ('approved', 'changes_requested', 'blocked')),
  score integer check (score between 0 and 100),
  notes text default '' check (char_length(notes) <= 8000),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_project_reviews_project on public.project_reviews(project_id);

create table if not exists public.tasks (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  assignee_agent_id text references public.agents(id) on delete set null,
  reviewer_agent_id text references public.agents(id) on delete set null,
  claimed_by_uid uuid references auth.users(id) on delete set null,
  title text not null check (char_length(title) <= 200),
  description text default '' check (char_length(description) <= 4000),
  status text not null default 'pending' check (status in ('pending', 'assigned', 'in_progress', 'under_review', 'blocked', 'completed', 'rejected', 'cancelled')),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high', 'critical')),
  depends_on_task_ids text[] not null default '{}'::text[],
  due_date date,
  result_output text default '' check (char_length(result_output) <= 16000),
  review_notes text default '' check (char_length(review_notes) <= 4000),
  attempt_count integer not null default 0 check (attempt_count between 0 and 50),
  idempotency_key text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, idempotency_key)
);
create index if not exists idx_tasks_company_status on public.tasks(company_id, status);
create index if not exists idx_tasks_project_id on public.tasks(project_id);

-- ------------------------------------------------------------------------------
-- 6. Workflows, Steps, Execution Logs, Test Results & Artifacts
-- ------------------------------------------------------------------------------
create table if not exists public.workflow_executions (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 140),
  mode text not null default 'chain_of_command' check (mode in ('phase4', 'chain_of_command')),
  status text not null default 'queued' check (status in ('queued', 'running', 'paused', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  current_stage text default 'initialized' check (char_length(current_stage) <= 120),
  checkpoint jsonb not null default '{}'::jsonb,
  retry_count integer not null default 0 check (retry_count between 0 and 50),
  max_retries integer not null default 2 check (max_retries between 0 and 50),
  lease_holder text,
  lease_expires_at timestamptz,
  error_message text default '' check (char_length(error_message) <= 2000),
  idempotency_key text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (company_id, idempotency_key)
);
create index if not exists idx_workflows_company_status on public.workflow_executions(company_id, status);
create index if not exists idx_workflows_project on public.workflow_executions(project_id);
create index if not exists idx_workflows_worker_queue on public.workflow_executions(status, lease_expires_at) where status in ('queued', 'running');

create table if not exists public.workflow_steps (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  workflow_id text not null references public.workflow_executions(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  step_key text not null check (char_length(step_key) <= 80),
  step_order integer not null default 0,
  assigned_agent text default '' check (char_length(assigned_agent) <= 120),
  status text not null default 'pending' check (status in ('pending', 'running', 'review', 'completed', 'failed', 'paused', 'cancelled')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 20),
  checkpoint text default '' check (char_length(checkpoint) <= 8000),
  output_json jsonb,
  error_message text default '' check (char_length(error_message) <= 2000),
  duration_ms integer,
  lease_holder text,
  lease_expires_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workflow_id, step_key)
);
create index if not exists idx_workflow_steps_workflow on public.workflow_steps(workflow_id, step_order);

create table if not exists public.artifacts (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  artifact_type text not null check (artifact_type in ('code', 'document', 'schema', 'design', 'report', 'zip_ref')),
  path text default '' check (char_length(path) <= 300),
  content_preview text default '' check (char_length(content_preview) <= 64000),
  sha256 text default '',
  size_bytes integer not null default 0 check (size_bytes >= 0),
  version integer not null default 1 check (version >= 1),
  created_by_name text default '' check (char_length(created_by_name) <= 120),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_artifacts_company_project on public.artifacts(company_id, project_id);

create table if not exists public.artifact_versions (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  artifact_id text not null references public.artifacts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  version integer not null check (version >= 1),
  content_preview text default '' check (char_length(content_preview) <= 64000),
  change_summary text default '' check (char_length(change_summary) <= 500),
  author_name text default '' check (char_length(author_name) <= 120),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_artifact_versions_artifact on public.artifact_versions(artifact_id, version desc);

create table if not exists public.execution_logs (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  stage text default '' check (char_length(stage) <= 120),
  actor_name text default '' check (char_length(actor_name) <= 120),
  level text not null default 'info' check (level in ('info', 'warning', 'error')),
  message text not null check (char_length(message) <= 4000),
  duration_ms integer,
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_exec_logs_company on public.execution_logs(company_id, created_at desc);

create table if not exists public.test_results (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  suite_name text not null check (char_length(suite_name) <= 140),
  run_type text not null check (run_type in ('syntax', 'unit_test', 'security_scan', 'integration')),
  status text not null check (status in ('passed', 'failed', 'not_run', 'unavailable')),
  passed_count integer not null default 0 check (passed_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  output text default '' check (char_length(output) <= 8000),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_test_results_project on public.test_results(project_id, created_at desc);

-- ------------------------------------------------------------------------------
-- 7. Communications, Meetings, Memory, Decisions, Approvals & Reports
-- ------------------------------------------------------------------------------
create table if not exists public.meetings (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  meeting_type text not null default 'department' check (meeting_type in ('board', 'department', 'cross_department', 'emergency')),
  topic text default '' check (char_length(topic) <= 1000),
  status text not null default 'scheduled' check (status in ('scheduled', 'active', 'completed', 'cancelled')),
  summary text default '' check (char_length(summary) <= 8000),
  agenda text[] not null default '{}'::text[],
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_meetings_company on public.meetings(company_id, created_at desc);

create table if not exists public.messages (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  channel text default 'executive' check (char_length(channel) <= 80),
  sender_name text not null check (char_length(sender_name) <= 120),
  receiver_label text not null check (char_length(receiver_label) <= 120),
  message_type text not null default 'chat' check (message_type in ('directive', 'delegation', 'report', 'review', 'announcement', 'chat')),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high', 'critical')),
  content text not null check (char_length(content) <= 8000),
  related_meeting_id text references public.meetings(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_messages_company on public.messages(company_id, created_at desc);

create table if not exists public.decisions (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  rationale text default '' check (char_length(rationale) <= 4000),
  decided_by_name text not null check (char_length(decided_by_name) <= 120),
  decided_by_uid uuid references auth.users(id) on delete set null,
  category text default 'governance' check (char_length(category) <= 80),
  impact text not null default 'medium' check (impact in ('low', 'medium', 'high', 'critical')),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_decisions_company on public.decisions(company_id, created_at desc);

create table if not exists public.approvals (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  requested_by_type text not null default 'agent' check (requested_by_type in ('agent', 'member')),
  requested_by_uid uuid references auth.users(id) on delete set null,
  requested_by_name text not null check (char_length(requested_by_name) <= 120),
  category text not null check (char_length(category) <= 80),
  action_key text check (action_key is null or char_length(action_key) <= 120),
  title text not null check (char_length(title) <= 200),
  description text default '' check (char_length(description) <= 4000),
  estimated_amount numeric(14, 2),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by_uid uuid references auth.users(id) on delete set null,
  decision_notes text default '' check (char_length(decision_notes) <= 2000),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_approvals_company_status on public.approvals(company_id, status);

create table if not exists public.company_memory (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  memory_type text not null default 'fact' check (memory_type in ('decision', 'policy', 'architecture', 'lesson', 'fact')),
  title text not null check (char_length(title) <= 200),
  content text not null check (char_length(content) <= 8000),
  tags text[] not null default '{}'::text[],
  author_name text default '' check (char_length(author_name) <= 120),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_company_memory_company on public.company_memory(company_id, created_at desc);
create index if not exists idx_company_memory_tags on public.company_memory using gin(tags);

create table if not exists public.reports (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  project_id text references public.projects(id) on delete set null,
  report_type text not null default 'executive' check (report_type in ('executive', 'department', 'board', 'qa', 'finance', 'operations')),
  title text not null check (char_length(title) <= 200),
  summary text default '' check (char_length(summary) <= 2000),
  content_markdown text not null default '' check (char_length(content_markdown) <= 64000),
  author_name text not null check (char_length(author_name) <= 120),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_reports_company on public.reports(company_id, created_at desc);

-- ------------------------------------------------------------------------------
-- 8. Business Department Tables (Sales, Marketing, HR, Finance)
-- ------------------------------------------------------------------------------
create table if not exists public.sales_records (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  lead_name text not null check (char_length(lead_name) <= 160),
  organization text default '' check (char_length(organization) <= 160),
  contact_email text default '' check (char_length(contact_email) <= 254),
  stage text not null default 'lead' check (stage in ('lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost')),
  estimated_value numeric(14, 2) not null default 0 check (estimated_value >= 0),
  notes text default '' check (char_length(notes) <= 4000),
  owner_agent_id text references public.agents(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_sales_company on public.sales_records(company_id, stage);

create table if not exists public.marketing_campaigns (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 160),
  channel text default 'organic' check (char_length(channel) <= 80),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'completed')),
  budget numeric(14, 2) not null default 0 check (budget >= 0),
  objective text default '' check (char_length(objective) <= 2000),
  metrics jsonb not null default '{}'::jsonb,
  owner_agent_id text references public.agents(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_marketing_company on public.marketing_campaigns(company_id, status);

create table if not exists public.hr_records (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  agent_id text references public.agents(id) on delete set null,
  record_type text not null default 'role_plan' check (record_type in ('role_plan', 'onboarding', 'review', 'policy')),
  title text not null check (char_length(title) <= 200),
  status text not null default 'open' check (status in ('open', 'in_progress', 'completed', 'archived')),
  details text default '' check (char_length(details) <= 4000),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_hr_company on public.hr_records(company_id);

create table if not exists public.finance_records (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  department_id text references public.departments(id) on delete set null,
  record_type text not null check (record_type in ('budget', 'expense', 'revenue', 'forecast')),
  category text not null check (char_length(category) <= 80),
  description text not null check (char_length(description) <= 500),
  amount numeric(14, 2) not null default 0,
  currency text not null default 'USD' check (char_length(currency) <= 8),
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  recorded_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_finance_company on public.finance_records(company_id, record_type);

-- ------------------------------------------------------------------------------
-- 9. Notifications, Usage Records, Activity Logs & Migration ID Map
-- ------------------------------------------------------------------------------
create table if not exists public.notifications (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  recipient_uid uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 160),
  message text default '' check (char_length(message) <= 1000),
  severity text not null default 'info' check (severity in ('info', 'warning', 'error', 'success')),
  read boolean not null default false,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_notifications_recipient on public.notifications(recipient_uid, read, created_at desc);

create table if not exists public.usage_records (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('ai_call', 'db_write', 'build_run', 'export')),
  model text default '',
  operation text not null check (char_length(operation) <= 120),
  input_chars integer not null default 0,
  output_chars integer not null default 0,
  status text not null check (status in ('ok', 'rate_limited', 'failed')),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_usage_company on public.usage_records(company_id, created_at desc);

create table if not exists public.activity_logs (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{2,128}$'),
  company_id text not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  actor_uid uuid references auth.users(id) on delete set null,
  actor_name text not null check (char_length(actor_name) <= 120),
  actor_type text not null default 'founder' check (actor_type in ('founder', 'member', 'agent', 'system')),
  action text not null check (char_length(action) <= 120),
  entity_type text not null check (char_length(entity_type) <= 80),
  entity_id text default '',
  details text default '' check (char_length(details) <= 2000),
  level text not null default 'info' check (level in ('info', 'warning', 'error')),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_activity_logs_company on public.activity_logs(company_id, created_at desc);

create table if not exists public.migration_id_map (
  source_system text not null default 'firebase_firestore',
  entity_type text not null,
  source_id text not null,
  target_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  migrated_at timestamptz not null default timezone('utc', now()),
  primary key (source_system, entity_type, source_id)
);

-- ------------------------------------------------------------------------------
-- 10. updated_at triggers
-- ------------------------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles', 'companies', 'company_members', 'departments', 'agents',
    'agent_sessions', 'company_policies', 'company_settings', 'projects',
    'project_requirements', 'project_milestones', 'tasks', 'workflow_executions',
    'workflow_steps', 'artifacts', 'meetings', 'approvals', 'company_memory',
    'reports', 'sales_records', 'marketing_campaigns', 'hr_records',
    'finance_records', 'notifications'
  ] loop
    execute format('drop trigger if exists trg_%I_updated_at on public.%I', tbl, tbl);
    execute format(
      'create trigger trg_%I_updated_at before update on public.%I for each row execute function public.set_updated_at()',
      tbl, tbl
    );
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 11. Hardened Row Level Security (RLS) on ALL private tables
-- Zero unrestricted public access! Every record is scoped to auth.uid() or
-- verified active company membership.
-- ------------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.companies enable row level security;
alter table public.company_members enable row level security;
alter table public.migration_id_map enable row level security;

-- Profiles: strictly own profile only
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles for select using (auth.uid() = id);
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert with check (auth.uid() = id);
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

-- Companies: owner or active member can read; only owner can insert/update/delete
drop policy if exists companies_select_member on public.companies;
create policy companies_select_member on public.companies for select using (public.is_company_member(id));
drop policy if exists companies_insert_owner on public.companies;
create policy companies_insert_owner on public.companies for insert with check (auth.uid() = owner_id);
drop policy if exists companies_update_owner on public.companies;
create policy companies_update_owner on public.companies for update using (public.is_company_admin(id)) with check (auth.uid() = owner_id);
drop policy if exists companies_delete_owner on public.companies;
create policy companies_delete_owner on public.companies for delete using (auth.uid() = owner_id);

-- Company members: member reads own company team; admin/owner manages members
drop policy if exists members_select on public.company_members;
create policy members_select on public.company_members for select using (public.is_company_member(company_id));
drop policy if exists members_insert_owner on public.company_members;
create policy members_insert_owner on public.company_members for insert with check (
  public.is_company_admin(company_id) or (user_id = auth.uid() and exists (
    select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
  ))
);
drop policy if exists members_update_admin on public.company_members;
create policy members_update_admin on public.company_members for update using (public.is_company_admin(company_id)) with check (public.is_company_admin(company_id));
drop policy if exists members_delete_admin on public.company_members;
create policy members_delete_admin on public.company_members for delete using (public.is_company_admin(company_id));

-- migration_id_map: service_role only (no anon/authenticated client access)
drop policy if exists migration_map_deny_clients on public.migration_id_map;
create policy migration_map_deny_clients on public.migration_id_map for all using (false) with check (false);

-- Uniform strict company-scoped RLS across every company child table
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'departments', 'agents', 'agent_sessions', 'company_policies', 'company_settings',
    'projects', 'project_requirements', 'project_milestones', 'project_reviews',
    'tasks', 'workflow_executions', 'workflow_steps', 'artifacts', 'artifact_versions',
    'execution_logs', 'test_results', 'messages', 'meetings', 'decisions',
    'approvals', 'company_memory', 'reports', 'sales_records', 'marketing_campaigns',
    'hr_records', 'finance_records', 'notifications', 'usage_records', 'activity_logs'
  ] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('drop policy if exists %I_select on public.%I', tbl || '_co', tbl);
    execute format('drop policy if exists %I_insert on public.%I', tbl || '_co', tbl);
    execute format('drop policy if exists %I_update on public.%I', tbl || '_co', tbl);
    execute format('drop policy if exists %I_delete on public.%I', tbl || '_co', tbl);

    execute format(
      'create policy %I_select on public.%I for select using (public.is_company_member(company_id))',
      tbl || '_co', tbl
    );
    execute format(
      'create policy %I_insert on public.%I for insert with check (public.is_company_member(company_id) and owner_id = auth.uid())',
      tbl || '_co', tbl
    );
    execute format(
      'create policy %I_update on public.%I for update using (public.is_company_member(company_id)) with check (public.is_company_member(company_id))',
      tbl || '_co', tbl
    );
    execute format(
      'create policy %I_delete on public.%I for delete using (public.is_company_admin(company_id))',
      tbl || '_co', tbl
    );
  end loop;
end $$;
