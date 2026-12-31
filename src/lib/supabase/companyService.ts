import { buildAgentSystemPrompt, CEO_BLUEPRINT, DEPARTMENT_BLUEPRINTS } from '../../server/blueprints.ts';
import { ensureAnonymousSession, formatSupabaseError, getSupabaseClient } from '../supabase.ts';
import {
  clampStr,
  clampStringArray,
  LIMITS,
  sanitizeCode,
  sanitizeId,
  sanitizeSlug,
} from './constants.ts';
import { mapCompany } from './mappers.ts';
import type { SbCompany } from './types.ts';

async function requireSessionUid(): Promise<{ uid: string; displayName: string }> {
  const session = await ensureAnonymousSession();
  const u = session.user;
  const displayName = clampStr(
    (u.user_metadata?.display_name as string | undefined) ||
      (u.email ? u.email.split('@')[0] : '') ||
      (u.is_anonymous ? 'Guest Founder' : 'Founder'),
    LIMITS.DISPLAY_NAME_MAX,
  );
  return { uid: u.id, displayName };
}

export async function getCompany(companyId: string): Promise<SbCompany | null> {
  const client = getSupabaseClient();
  const { data, error } = await client.from('companies').select('*').eq('id', companyId).maybeSingle();
  if (error) formatSupabaseError(error, 'companies.get');
  return data ? mapCompany(data) : null;
}

export async function listOwnedCompanies(maxItems: number = LIMITS.LIST_QUERY_DEFAULT_LIMIT): Promise<SbCompany[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('companies')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(maxItems);
  if (error) formatSupabaseError(error, 'companies.list');
  return (data ?? []).map(mapCompany);
}

export function subscribeOwnedCompanies(
  onChange: (companies: SbCompany[]) => void,
  maxItems = 25,
): () => void {
  const client = getSupabaseClient();
  const refresh = () => {
    void listOwnedCompanies(maxItems)
      .then(onChange)
      .catch((err) => console.warn('[supabase:realtime] companies refresh failed:', err));
  };
  const channel = client
    .channel(`companies_live_${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'companies' }, refresh)
    .subscribe();
  return () => {
    void client.removeChannel(channel);
  };
}

export interface CreateCompanyInput {
  id?: string;
  name: string;
  industry: string;
  description?: string;
  objectives?: string;
  initialIdea?: string;
  companySize?: string;
  operationalPreferences?: string;
  goals?: string;
  targetCustomers?: string;
  workflowStatus?: 'active' | 'paused';
  ceoStrategicPlan?: string | null;
}

/**
 * Idempotently provisions a company, founder membership, CEO, all 11 departments,
 * department heads, team leads, specialized AI employees, initial MVP project,
 * governance charter memory, kickoff message, decision, notification, and audit log.
 */
export async function createOrSyncCompanyOrganization(input: CreateCompanyInput): Promise<SbCompany> {
  const client = getSupabaseClient();
  const { uid, displayName } = await requireSessionUid();
  const companyName = clampStr(input.name, LIMITS.COMPANY_NAME_MAX);
  const industry = clampStr(input.industry, LIMITS.INDUSTRY_MAX);
  if (companyName.length < 2) throw new Error('Company name must be at least 2 characters.');
  if (industry.length < 2) throw new Error('Industry must be at least 2 characters.');

  const nameSlug = sanitizeSlug(companyName).slice(0, 32) || 'company';
  const uidPrefix = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase() || 'usr';
  const companyId = input.id ? sanitizeId(input.id, 'co') : sanitizeId(`co_${uidPrefix}_${nameSlug}`, 'co');

  const existing = await getCompany(companyId);
  if (existing?.initialized) {
    return existing;
  }

  const operationalPreferences = clampStr(
    input.operationalPreferences || 'Balanced Governance (Founder approves budgets & outreach)',
    LIMITS.OPS_PREFS_MAX,
  );

  // 1. Upsert root company + founder membership
  const { error: coErr } = await client.from('companies').upsert(
    {
      id: companyId,
      owner_id: uid,
      name: companyName,
      industry,
      description: clampStr(input.description, LIMITS.DESCRIPTION_MAX),
      objectives: clampStr(input.objectives, LIMITS.DESCRIPTION_MAX),
      initial_idea: clampStr(input.initialIdea, LIMITS.INITIAL_IDEA_MAX),
      company_size: clampStr(input.companySize || 'Startup (15-40 Agents)', LIMITS.COMPANY_SIZE_MAX),
      operational_preferences: operationalPreferences,
      goals: clampStr(input.goals, LIMITS.GOALS_MAX),
      target_customers: clampStr(input.targetCustomers, LIMITS.CUSTOMERS_MAX),
      workflow_status: input.workflowStatus === 'paused' ? 'paused' : 'active',
      ceo_strategic_plan: clampStr(input.ceoStrategicPlan, LIMITS.CEO_PLAN_MAX),
      initialized: false,
    },
    { onConflict: 'id' },
  );
  if (coErr) formatSupabaseError(coErr, 'companies.upsert');

  const { error: memErr } = await client.from('company_members').upsert(
    {
      company_id: companyId,
      user_id: uid,
      display_name: displayName,
      role: 'founder',
      status: 'active',
    },
    { onConflict: 'company_id,user_id' },
  );
  if (memErr) formatSupabaseError(memErr, 'company_members.upsert');

  // 2. Provision CEO agent
  const ceoId = sanitizeId(`${companyId}_ceo`, 'agent');
  const deptRows: Record<string, unknown>[] = [];
  const headAgentRows: Record<string, unknown>[] = [];
  const leadAgentRows: Record<string, unknown>[] = [];
  const empAgentRows: Record<string, unknown>[] = [];

  const ceoRow = {
    id: ceoId,
    company_id: companyId,
    owner_id: uid,
    department_id: null,
    employee_code: sanitizeCode(CEO_BLUEPRINT.code),
    name: clampStr(CEO_BLUEPRINT.name, LIMITS.DISPLAY_NAME_MAX),
    designation: clampStr(CEO_BLUEPRINT.designation, LIMITS.DISPLAY_NAME_MAX),
    tier: 'ceo',
    manager_agent_id: null,
    responsibilities: clampStr(CEO_BLUEPRINT.responsibilities, LIMITS.AGENT_RESPS_MAX),
    skills: clampStringArray(CEO_BLUEPRINT.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
    system_prompt: clampStr(
      buildAgentSystemPrompt({
        companyName,
        industry,
        designation: CEO_BLUEPRINT.designation,
        departmentName: 'Executive Office',
        responsibilities: CEO_BLUEPRINT.responsibilities,
        tier: 'ceo',
      }),
      LIMITS.AGENT_PROMPT_MAX,
    ),
    status: 'active',
    current_task_summary: 'Ready for founder directive',
  };

  let empSeq = 1;
  for (const deptBp of DEPARTMENT_BLUEPRINTS) {
    const deptId = sanitizeId(`${companyId}_dept_${deptBp.slug}`, 'dept');
    const headId = sanitizeId(`${companyId}_head_${deptBp.code.toLowerCase()}`, 'agent');
    const leadId = sanitizeId(`${companyId}_lead_${deptBp.code.toLowerCase()}`, 'agent');
    const deptCode = sanitizeCode(deptBp.code);

    deptRows.push({
      id: deptId,
      company_id: companyId,
      owner_id: uid,
      name: clampStr(deptBp.name, LIMITS.DEPT_NAME_MAX),
      slug: sanitizeSlug(deptBp.slug),
      code: deptCode,
      description: clampStr(deptBp.description, LIMITS.DEPT_DESC_MAX),
      objectives: clampStr(deptBp.objectives, LIMITS.DEPT_DESC_MAX),
      head_agent_id: headId,
      team_lead_agent_id: leadId,
      budget_allocated: Number(deptBp.budgetAllocated) || 0,
      kpi_summary: 'Initialized in Supabase — awaiting first directive',
      status: 'active',
    });

    headAgentRows.push({
      id: headId,
      company_id: companyId,
      owner_id: uid,
      department_id: deptId,
      employee_code: sanitizeCode(`${deptCode}_HEAD`),
      name: clampStr(deptBp.headName, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(deptBp.headTitle, LIMITS.DISPLAY_NAME_MAX),
      tier: deptBp.headTier,
      manager_agent_id: ceoId,
      responsibilities: clampStr(deptBp.objectives, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(deptBp.headSkills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      system_prompt: clampStr(
        buildAgentSystemPrompt({
          companyName,
          industry,
          designation: deptBp.headTitle,
          departmentName: deptBp.name,
          responsibilities: deptBp.objectives,
          tier: deptBp.headTier,
        }),
        LIMITS.AGENT_PROMPT_MAX,
      ),
      status: 'active',
    });

    leadAgentRows.push({
      id: leadId,
      company_id: companyId,
      owner_id: uid,
      department_id: deptId,
      employee_code: sanitizeCode(`${deptCode}_LEAD`),
      name: clampStr(deptBp.leadName, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(deptBp.leadTitle, LIMITS.DISPLAY_NAME_MAX),
      tier: 'lead',
      manager_agent_id: headId,
      responsibilities: clampStr(`Lead execution and review deliverables for ${deptBp.name}.`, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(deptBp.leadSkills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      system_prompt: clampStr(
        buildAgentSystemPrompt({
          companyName,
          industry,
          designation: deptBp.leadTitle,
          departmentName: deptBp.name,
          responsibilities: `Coordinate team execution and review outputs for ${deptBp.name}.`,
          tier: 'lead',
        }),
        LIMITS.AGENT_PROMPT_MAX,
      ),
      status: 'active',
    });

    for (const emp of deptBp.employees) {
      const empId = sanitizeId(`${companyId}_emp_${deptBp.code.toLowerCase()}_${empSeq}`, 'agent');
      const empCode = sanitizeCode(`${deptCode}_E${String(empSeq).padStart(2, '0')}`);
      empSeq += 1;

      empAgentRows.push({
        id: empId,
        company_id: companyId,
        owner_id: uid,
        department_id: deptId,
        employee_code: empCode,
        name: clampStr(emp.name, LIMITS.DISPLAY_NAME_MAX),
        designation: clampStr(emp.designation, LIMITS.DISPLAY_NAME_MAX),
        tier: 'employee',
        manager_agent_id: leadId,
        responsibilities: clampStr(emp.responsibilities, LIMITS.AGENT_RESPS_MAX),
        skills: clampStringArray(emp.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
        system_prompt: clampStr(
          buildAgentSystemPrompt({
            companyName,
            industry,
            designation: emp.designation,
            departmentName: deptBp.name,
            responsibilities: emp.responsibilities,
            tier: 'employee',
          }),
          LIMITS.AGENT_PROMPT_MAX,
        ),
        status: 'active',
      });
    }
  }

  // Insert in FK-safe order: departments -> CEO -> heads -> leads -> employees
  const { error: deptErr } = await client.from('departments').upsert(deptRows, { onConflict: 'id' });
  if (deptErr) formatSupabaseError(deptErr, 'departments.upsert');

  const { error: ceoErr } = await client.from('agents').upsert([ceoRow], { onConflict: 'id' });
  if (ceoErr) formatSupabaseError(ceoErr, 'agents.ceo.upsert');

  const { error: headsErr } = await client.from('agents').upsert(headAgentRows, { onConflict: 'id' });
  if (headsErr) formatSupabaseError(headsErr, 'agents.heads.upsert');

  const { error: leadsErr } = await client.from('agents').upsert(leadAgentRows, { onConflict: 'id' });
  if (leadsErr) formatSupabaseError(leadsErr, 'agents.leads.upsert');

  const { error: empsErr } = await client.from('agents').upsert(empAgentRows, { onConflict: 'id' });
  if (empsErr) formatSupabaseError(empsErr, 'agents.employees.upsert');

  // Seed initial project, charter memory, kickoff message, decision, notification, audit log
  const initialProjectId = sanitizeId(`${companyId}_prj_mvp`, 'prj');
  await client.from('projects').upsert(
    {
      id: initialProjectId,
      company_id: companyId,
      owner_id: uid,
      name: clampStr(`${companyName} — Initial Product MVP`, LIMITS.PROJECT_NAME_MAX),
      description: clampStr(input.initialIdea || input.description || 'Initial autonomous product initiative.', LIMITS.PROJECT_DESC_MAX),
      tech_stack: 'React + TypeScript + Supabase PostgreSQL + Realtime',
      status: 'planned',
      priority: 'high',
      progress: 0,
      current_stage: 'initialized',
    },
    { onConflict: 'id' },
  );

  await Promise.all([
    client.from('messages').upsert(
      {
        id: sanitizeId(`${companyId}_init_msg`, 'msg'),
        company_id: companyId,
        owner_id: uid,
        channel: 'executive',
        sender_name: CEO_BLUEPRINT.name,
        receiver_label: 'All Departments',
        message_type: 'announcement',
        priority: 'high',
        content: clampStr(
          `${companyName} is initialized in Supabase PostgreSQL with ${DEPARTMENT_BLUEPRINTS.length} departments, executives, team leads, and specialist AI agents. All consequential external actions require founder approval.`,
          LIMITS.MSG_CONTENT_MAX,
        ),
      },
      { onConflict: 'id' },
    ),
    client.from('company_memory').upsert(
      {
        id: sanitizeId(`${companyId}_init_mem`, 'mem'),
        company_id: companyId,
        owner_id: uid,
        memory_type: 'policy',
        title: 'Founder Governance Charter',
        content: clampStr(
          `Governance policy: ${operationalPreferences}. Founder approval is mandatory for spending, external outreach, and strategic pivots.`,
          LIMITS.MEMORY_CONTENT_MAX,
        ),
        tags: ['governance', 'charter', 'founder'],
        author_name: CEO_BLUEPRINT.name,
      },
      { onConflict: 'id' },
    ),
    client.from('decisions').upsert(
      {
        id: sanitizeId(`${companyId}_init_dec`, 'dec'),
        company_id: companyId,
        owner_id: uid,
        title: 'Initialize Autonomous Organization in Supabase',
        rationale: `Provisioned CEO, ${DEPARTMENT_BLUEPRINTS.length} departments, and full reporting hierarchy backed by Supabase PostgreSQL with Row Level Security.`,
        decided_by_name: displayName,
        decided_by_uid: uid,
        category: 'governance',
        impact: 'high',
      },
      { onConflict: 'id' },
    ),
    client.from('notifications').upsert(
      {
        id: sanitizeId(`${companyId}_init_notif`, 'notif'),
        company_id: companyId,
        owner_id: uid,
        recipient_uid: uid,
        title: `${companyName} ready on Supabase`,
        message: `Initialized ${DEPARTMENT_BLUEPRINTS.length} departments and reporting lines cleanly.`,
        severity: 'success',
        read: false,
      },
      { onConflict: 'id' },
    ),
    client.from('activity_logs').upsert(
      {
        id: sanitizeId(`${companyId}_init_aud`, 'aud'),
        company_id: companyId,
        owner_id: uid,
        actor_uid: uid,
        actor_name: displayName,
        actor_type: 'founder',
        action: 'company.supabase_initialized',
        entity_type: 'company',
        entity_id: companyId,
        details: clampStr(`Initialized ${DEPARTMENT_BLUEPRINTS.length} departments in Supabase PostgreSQL.`, LIMITS.AUDIT_DETAILS_MAX),
        level: 'info',
      },
      { onConflict: 'id' },
    ),
  ]);

  const { error: finalizeErr } = await client
    .from('companies')
    .update({ initialized: true })
    .eq('id', companyId);
  if (finalizeErr) formatSupabaseError(finalizeErr, 'companies.finalize');

  const saved = await getCompany(companyId);
  if (!saved || !saved.initialized) {
    throw new Error('Company initialization could not be verified in Supabase PostgreSQL.');
  }
  return saved;
}

export async function setCompanyWorkflowStatus(
  companyId: string,
  workflowStatus: 'active' | 'paused',
): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('companies')
    .update({ workflow_status: workflowStatus })
    .eq('id', companyId);
  if (error) formatSupabaseError(error, 'companies.workflowStatus');
}

export async function updateCompanyProfile(
  companyId: string,
  patch: Partial<
    Pick<
      SbCompany,
      'name' | 'industry' | 'description' | 'objectives' | 'initialIdea' | 'goals' | 'targetCustomers' | 'ceoStrategicPlan'
    >
  >,
): Promise<void> {
  const client = getSupabaseClient();
  const clean: Record<string, unknown> = {};
  if (patch.name !== undefined) clean.name = clampStr(patch.name, LIMITS.COMPANY_NAME_MAX);
  if (patch.industry !== undefined) clean.industry = clampStr(patch.industry, LIMITS.INDUSTRY_MAX);
  if (patch.description !== undefined) clean.description = clampStr(patch.description, LIMITS.DESCRIPTION_MAX);
  if (patch.objectives !== undefined) clean.objectives = clampStr(patch.objectives, LIMITS.DESCRIPTION_MAX);
  if (patch.initialIdea !== undefined) clean.initial_idea = clampStr(patch.initialIdea, LIMITS.INITIAL_IDEA_MAX);
  if (patch.goals !== undefined) clean.goals = clampStr(patch.goals, LIMITS.GOALS_MAX);
  if (patch.targetCustomers !== undefined) clean.target_customers = clampStr(patch.targetCustomers, LIMITS.CUSTOMERS_MAX);
  if (patch.ceoStrategicPlan !== undefined) clean.ceo_strategic_plan = clampStr(patch.ceoStrategicPlan, LIMITS.CEO_PLAN_MAX);
  const { error } = await client.from('companies').update(clean).eq('id', companyId);
  if (error) formatSupabaseError(error, 'companies.update');
}
