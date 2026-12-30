import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Founder'),
  role: text('role').notNull().default('founder'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const companies = pgTable(
  'companies',
  {
    id: serial('id').primaryKey(),
    ownerId: integer('owner_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    industry: text('industry').notNull(),
    description: text('description').notNull(),
    objectives: text('objectives').notNull(),
    initialIdea: text('initial_idea').notNull(),
    companySize: text('company_size').notNull().default('Startup (15-40 Agents)'),
    operationalPreferences: text('operational_preferences').notNull().default('Balanced Governance'),
    goals: text('goals').notNull(),
    targetCustomers: text('target_customers').notNull(),
    workflowStatus: text('workflow_status').notNull().default('active'), // active | paused
    ceoStrategicPlan: text('ceo_strategic_plan').default(''),
    ceoAnnouncements: jsonb('ceo_announcements').$type<Array<{ id: string; title: string; message: string; date: string }>>().default([]),
    isDemoSeeded: boolean('is_demo_seeded').notNull().default(false),
    ceoActivatedAt: timestamp('ceo_activated_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('companies_owner_idx').on(table.ownerId)],
);

export const departments = pgTable(
  'departments',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    code: text('code').notNull(),
    description: text('description').notNull(),
    objectives: text('objectives').notNull().default(''),
    headAgentId: integer('head_agent_id'),
    teamLeadAgentId: integer('team_lead_agent_id'),
    budgetAllocated: numeric('budget_allocated', { precision: 12, scale: 2 }).default('0'),
    isRecommended: boolean('is_recommended').notNull().default(false),
    kpiSummary: text('kpi_summary').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('departments_company_idx').on(table.companyId)],
);

export const agents = pgTable(
  'agents',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    employeeCode: text('employee_code').notNull(),
    name: text('name').notNull(),
    designation: text('designation').notNull(),
    tier: text('tier').notNull().default('employee'), // founder | ceo | executive | head | lead | employee
    managerAgentId: integer('manager_agent_id'),
    responsibilities: text('responsibilities').notNull(),
    skills: jsonb('skills').$type<string[]>().notNull().default([]),
    systemPrompt: text('system_prompt').notNull(),
    status: text('status').notNull().default('active'), // active | inactive | busy
    currentTaskSummary: text('current_task_summary').default('Available'),
    performanceHistory: jsonb('performance_history')
      .$type<Array<{ period: string; note: string; rating: string }>>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('agents_company_idx').on(table.companyId),
    index('agents_department_idx').on(table.departmentId),
  ],
);

export const projects = pgTable(
  'projects',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    ownerAgentId: integer('owner_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('active'), // planned | active | review | completed | on_hold
    priority: text('priority').notNull().default('high'),
    progress: integer('progress').notNull().default(0),
    targetDate: text('target_date').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('projects_company_idx').on(table.companyId)],
);

export const tasks = pgTable(
  'tasks',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    projectId: integer('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    assigneeAgentId: integer('assignee_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    reviewerAgentId: integer('reviewer_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('pending'), // pending | assigned | in_progress | under_review | blocked | completed | rejected
    priority: text('priority').notNull().default('medium'), // low | medium | high | critical
    dueDate: text('due_date').default(''),
    resultOutput: text('result_output').default(''),
    reviewNotes: text('review_notes').default(''),
    dependencyTaskIds: jsonb('dependency_task_ids').$type<number[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('tasks_company_idx').on(table.companyId),
    index('tasks_status_idx').on(table.status),
  ],
);

export const meetings = pgTable(
  'meetings',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    meetingType: text('meeting_type').notNull().default('board'), // board | department | cross_department | emergency
    topic: text('topic').notNull(),
    agenda: jsonb('agenda').$type<string[]>().notNull().default([]),
    participantAgentIds: jsonb('participant_agent_ids').$type<number[]>().notNull().default([]),
    status: text('status').notNull().default('scheduled'), // scheduled | active | completed
    summary: text('summary').default(''),
    minutes: text('minutes').default(''),
    actionItems: jsonb('action_items')
      .$type<Array<{ item: string; owner: string; dueDate: string; status: string }>>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('meetings_company_idx').on(table.companyId)],
);

export const meetingMessages = pgTable(
  'meeting_messages',
  {
    id: serial('id').primaryKey(),
    meetingId: integer('meeting_id')
      .references(() => meetings.id, { onDelete: 'cascade' })
      .notNull(),
    senderType: text('sender_type').notNull().default('agent'), // founder | agent
    senderAgentId: integer('sender_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    senderName: text('sender_name').notNull(),
    senderRole: text('sender_role').notNull(),
    stance: text('stance').default('proposal'), // proposal | agree | disagree | concern | decision | question
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('meeting_messages_meeting_idx').on(table.meetingId)],
);

export const communications = pgTable(
  'communications',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    senderAgentId: integer('sender_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    senderName: text('sender_name').notNull(),
    receiverAgentId: integer('receiver_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    receiverDepartmentId: integer('receiver_department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    receiverLabel: text('receiver_label').notNull(),
    messageType: text('message_type').notNull(), // task_assignment | task_completion | approval_request | progress_update | issue_report | meeting_invitation | cross_department_request | escalation
    relatedProjectId: integer('related_project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    relatedTaskId: integer('related_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    priority: text('priority').notNull().default('medium'),
    content: text('content').notNull(),
    responseStatus: text('response_status').notNull().default('sent'), // sent | acknowledged | resolved | escalated
    hopCount: integer('hop_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('communications_company_idx').on(table.companyId)],
);

export const approvals = pgTable(
  'approvals',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    requestedByAgentId: integer('requested_by_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    requestedByName: text('requested_by_name').notNull(),
    category: text('category').notNull(), // budget | strategy | hiring | sales_outreach | architecture | policy
    title: text('title').notNull(),
    description: text('description').notNull(),
    estimatedAmount: numeric('estimated_amount', { precision: 12, scale: 2 }),
    status: text('status').notNull().default('pending'), // pending | approved | rejected
    decisionNotes: text('decision_notes').default(''),
    decidedAt: timestamp('decided_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('approvals_company_idx').on(table.companyId)],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    projectId: integer('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    createdByAgentId: integer('created_by_agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    artifactType: text('artifact_type').notNull(), // requirements | architecture | schema | api_spec | code | test_report | security_audit | documentation
    title: text('title').notNull(),
    content: text('content').notNull(),
    language: text('language').default('markdown'),
    reviewStatus: text('review_status').notNull().default('draft'), // draft | reviewed | approved | changes_requested
    isExecuted: boolean('is_executed').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('artifacts_company_idx').on(table.companyId)],
);

export const salesLeads = pgTable(
  'sales_leads',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    contactName: text('contact_name').notNull(),
    organization: text('organization').notNull(),
    email: text('email').default(''),
    industry: text('industry').default(''),
    stage: text('stage').notNull().default('new_lead'), // new_lead | qualified | contacted | interested | proposal_sent | negotiation | won | lost
    estimatedValue: numeric('estimated_value', { precision: 12, scale: 2 }).default('0'),
    leadScore: integer('lead_score').default(50),
    ownerAgentName: text('owner_agent_name').default('Lead Research Agent'),
    outreachDraft: text('outreach_draft').default(''),
    notes: text('notes').default(''),
    nextFollowUp: text('next_follow_up').default(''),
    isDemo: boolean('is_demo').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('sales_leads_company_idx').on(table.companyId)],
);

export const marketingCampaigns = pgTable(
  'marketing_campaigns',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    channel: text('channel').notNull(),
    targetAudience: text('target_audience').notNull(),
    objective: text('objective').notNull(),
    status: text('status').notNull().default('planned'), // planned | active | paused | completed
    budgetEstimate: numeric('budget_estimate', { precision: 12, scale: 2 }).default('0'),
    contentDraft: text('content_draft').default(''),
    seoKeywords: jsonb('seo_keywords').$type<string[]>().notNull().default([]),
    performanceNotes: text('performance_notes').default(''),
    isSimulated: boolean('is_simulated').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('marketing_campaigns_company_idx').on(table.companyId)],
);

export const financialRecords = pgTable(
  'financial_records',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    recordType: text('record_type').notNull(), // budget | expense | revenue | forecast
    category: text('category').notNull(),
    title: text('title').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    dataStatus: text('data_status').notNull().default('simulated'), // actual | estimated | simulated
    period: text('period').notNull(),
    approvalStatus: text('approval_status').notNull().default('pending'), // pending | approved | rejected
    notes: text('notes').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('financial_records_company_idx').on(table.companyId)],
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    customerName: text('customer_name').notNull(),
    customerEmail: text('customer_email').default(''),
    subject: text('subject').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull().default('general'),
    priority: text('priority').notNull().default('medium'),
    status: text('status').notNull().default('open'), // open | in_progress | escalated | resolved
    assignedAgentName: text('assigned_agent_name').default('Customer Query Agent'),
    aiDraftResponse: text('ai_draft_response').default(''),
    satisfactionRating: integer('satisfaction_rating'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('support_tickets_company_idx').on(table.companyId)],
);

export const hrRecords = pgTable(
  'hr_records',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    recordType: text('record_type').notNull(), // staffing_plan | recruitment | onboarding | performance_review
    title: text('title').notNull(),
    candidateOrAgentName: text('candidate_or_agent_name').notNull(),
    targetRole: text('target_role').notNull(),
    stage: text('stage').notNull().default('planned'),
    summary: text('summary').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('hr_records_company_idx').on(table.companyId)],
);

export const knowledgeDocs = pgTable(
  'knowledge_docs',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    docType: text('doc_type').notNull().default('policy'), // mission | policy | requirements | minutes | report | decision | research
    title: text('title').notNull(),
    content: text('content').notNull(),
    allowedDepartments: jsonb('allowed_departments').$type<string[]>().notNull().default(['all']),
    authorName: text('author_name').notNull().default('CEO Agent'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('knowledge_docs_company_idx').on(table.companyId)],
);

export const companyReports = pgTable(
  'company_reports',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    reportType: text('report_type').notNull(), // daily | weekly | monthly | department | project | sales | financial | risk
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    content: text('content').notNull(),
    recommendations: jsonb('recommendations').$type<string[]>().notNull().default([]),
    generatedByName: text('generated_by_name').notNull().default('CEO Agent'),
    isAiGenerated: boolean('is_ai_generated').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('company_reports_company_idx').on(table.companyId)],
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    actorType: text('actor_type').notNull().default('system'), // founder | agent | system
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id'),
    details: text('details').notNull(),
    level: text('level').notNull().default('info'), // info | warning | error
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('activity_logs_company_idx').on(table.companyId)],
);

export const agentExecutions = pgTable(
  'agent_executions',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    agentId: integer('agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    agentName: text('agent_name').notNull(),
    workflowName: text('workflow_name').notNull(),
    status: text('status').notNull().default('running'), // running | completed | failed | timeout
    inputSummary: text('input_summary').notNull(),
    outputSummary: text('output_summary').default(''),
    durationMs: integer('duration_ms').default(0),
    retryCount: integer('retry_count').notNull().default(0),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('agent_executions_company_idx').on(table.companyId)],
);

// ---------- PHASE 3: AUTONOMOUS PRODUCT DEVELOPMENT ENGINE ----------

export const devProjects = pgTable(
  'dev_projects',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    linkedProjectId: integer('linked_project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    idea: text('idea').notNull(),
    requirementsOverride: text('requirements_override').default(''),
    techStack: text('tech_stack').notNull().default('react-fastapi-sqlite'), // react-fastapi-sqlite | react-node-sqlite | custom
    status: text('status').notNull().default('queued'), // queued | running | paused | awaiting_approval | completed | failed | cancelled
    currentStage: text('current_stage').default('queued'),
    workspaceRelPath: text('workspace_rel_path').notNull(),
    executionMode: text('execution_mode').notNull().default('sandboxed_allowlist'), // external_worker | sandboxed_allowlist | unavailable
    previewUrl: text('preview_url'),
    previewStatus: text('preview_status').notNull().default('stopped'), // stopped | starting | running | failed | unavailable
    healthStatus: text('health_status').notNull().default('unknown'), // unknown | healthy | unhealthy | unavailable
    maxToolCallsPerStep: integer('max_tool_calls_per_step').notNull().default(16),
    maxDebugRetries: integer('max_debug_retries').notNull().default(2),
    totalToolCalls: integer('total_tool_calls').notNull().default(0),
    totalInputChars: integer('total_input_chars').notNull().default(0),
    totalOutputChars: integer('total_output_chars').notNull().default(0),
    estimatedCostUsd: numeric('estimated_cost_usd', { precision: 10, scale: 6 }).notNull().default('0'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('dev_projects_company_idx').on(table.companyId),
    index('dev_projects_status_idx').on(table.status),
  ],
);

export const devWorkflowSteps = pgTable(
  'dev_workflow_steps',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    stageKey: text('stage_key').notNull(), // ceo | product_manager | cto | database_engineer | backend_developer | frontend_developer | ai_engineer | qa_engineer | security_engineer | devops | founder_approval
    title: text('title').notNull(),
    agentName: text('agent_name').notNull(),
    agentRole: text('agent_role').notNull(),
    parallelGroup: integer('parallel_group').notNull().default(0),
    dependsOnKeys: jsonb('depends_on_keys').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('pending'), // pending | running | completed | failed | skipped | awaiting_approval | cancelled
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(2),
    inputSummary: text('input_summary').default(''),
    outputSummary: text('output_summary').default(''),
    checkpointJson: jsonb('checkpoint_json').$type<Record<string, unknown>>().default({}),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('dev_workflow_steps_project_idx').on(table.devProjectId)],
);

export const devToolCalls = pgTable(
  'dev_tool_calls',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    stepId: integer('step_id').references(() => devWorkflowSteps.id, {
      onDelete: 'set null',
    }),
    agentName: text('agent_name').notNull(),
    toolName: text('tool_name').notNull(),
    argsJson: jsonb('args_json').$type<Record<string, unknown>>().notNull().default({}),
    resultJson: jsonb('result_json').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('ok'), // ok | error | denied | timeout | unavailable
    durationMs: integer('duration_ms').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('dev_tool_calls_project_idx').on(table.devProjectId)],
);

export const devFiles = pgTable(
  'dev_files',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    relPath: text('rel_path').notNull(),
    version: integer('version').notNull().default(1),
    sizeBytes: integer('size_bytes').notNull().default(0),
    sha256: text('sha256').notNull(),
    authorAgent: text('author_agent').notNull().default('system'),
    changeSummary: text('change_summary').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('dev_files_project_idx').on(table.devProjectId)],
);

export const devFileVersions = pgTable(
  'dev_file_versions',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: integer('file_id')
      .references(() => devFiles.id, { onDelete: 'cascade' })
      .notNull(),
    relPath: text('rel_path').notNull(),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    sha256: text('sha256').notNull(),
    authorAgent: text('author_agent').notNull(),
    changeSummary: text('change_summary').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('dev_file_versions_project_idx').on(table.devProjectId),
    index('dev_file_versions_file_idx').on(table.fileId),
  ],
);

export const devCommandRuns = pgTable(
  'dev_command_runs',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    stepId: integer('step_id').references(() => devWorkflowSteps.id, {
      onDelete: 'set null',
    }),
    toolCallId: integer('tool_call_id').references(() => devToolCalls.id, {
      onDelete: 'set null',
    }),
    agentName: text('agent_name').notNull().default('system'),
    commandLabel: text('command_label').notNull(),
    binary: text('binary').notNull(),
    argsJson: jsonb('args_json').$type<string[]>().notNull().default([]),
    cwdRel: text('cwd_rel').notNull().default('.'),
    executionMode: text('execution_mode').notNull().default('sandboxed_allowlist'), // external_worker | sandboxed_allowlist | unavailable
    exitCode: integer('exit_code'),
    stdout: text('stdout').default(''),
    stderr: text('stderr').default(''),
    durationMs: integer('duration_ms').notNull().default(0),
    status: text('status').notNull().default('passed'), // passed | failed | timeout | unavailable
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('dev_command_runs_project_idx').on(table.devProjectId)],
);

export const devTestResults = pgTable(
  'dev_test_results',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    stepId: integer('step_id').references(() => devWorkflowSteps.id, {
      onDelete: 'set null',
    }),
    commandRunId: integer('command_run_id').references(() => devCommandRuns.id, {
      onDelete: 'set null',
    }),
    runType: text('run_type').notNull(), // unit | integration | build | health | security_scan | syntax
    suiteName: text('suite_name').notNull(),
    status: text('status').notNull().default('not_run'), // passed | failed | not_run | unavailable
    passedCount: integer('passed_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    output: text('output').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('dev_test_results_project_idx').on(table.devProjectId)],
);

export const devPreviewSessions = pgTable(
  'dev_preview_sessions',
  {
    id: serial('id').primaryKey(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    status: text('status').notNull().default('stopped'), // stopped | starting | running | failed | unavailable
    executionMode: text('execution_mode').notNull().default('unavailable'),
    backendPort: integer('backend_port'),
    frontendPort: integer('frontend_port'),
    previewUrl: text('preview_url'),
    healthEndpoint: text('health_endpoint'),
    lastHealthStatus: text('last_health_status').default('unknown'),
    lastHealthCheckAt: timestamp('last_health_check_at'),
    logs: text('logs').default(''),
    containerOrPid: text('container_or_pid'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('dev_preview_sessions_project_idx').on(table.devProjectId)],
);

export const devEvents = pgTable(
  'dev_events',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    devProjectId: integer('dev_project_id')
      .references(() => devProjects.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(), // stage | decision | tool_call | tool_result | file_written | command | test | build | debug | error | handover | approval | preview
    agentName: text('agent_name').notNull(),
    stageKey: text('stage_key').default(''),
    summary: text('summary').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('dev_events_project_idx').on(table.devProjectId)],
);

export const devApiUsage = pgTable(
  'dev_api_usage',
  {
    id: serial('id').primaryKey(),
    companyId: integer('company_id')
      .references(() => companies.id, { onDelete: 'cascade' })
      .notNull(),
    devProjectId: integer('dev_project_id').references(() => devProjects.id, {
      onDelete: 'set null',
    }),
    agentName: text('agent_name').notNull(),
    model: text('model').notNull(),
    operation: text('operation').notNull(),
    inputChars: integer('input_chars').notNull().default(0),
    outputChars: integer('output_chars').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    status: text('status').notNull().default('completed'), // completed | failed | rate_limited
    errorMessage: text('error_message'),
    estimatedCostUsd: numeric('estimated_cost_usd', { precision: 10, scale: 6 }).notNull().default('0'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('dev_api_usage_project_idx').on(table.devProjectId)],
);

