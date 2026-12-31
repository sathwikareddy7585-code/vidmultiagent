export type ViewKey =
  | 'overview'
  | 'activation'
  | 'company'
  | 'org_chart'
  | 'departments'
  | 'employees'
  | 'meetings'
  | 'communications'
  | 'tasks'
  | 'projects'
  | 'product_dev'
  | 'sales'
  | 'marketing'
  | 'hr'
  | 'finance'
  | 'support'
  | 'reports'
  | 'logs'
  | 'infra_setup'
  | 'settings';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: string;
  isAnonymous?: boolean;
}

export interface Company {
  id: number;
  supabaseId?: string;
  ownerId: number;
  name: string;
  industry: string;
  description: string;
  objectives: string;
  initialIdea: string;
  companySize: string;
  operationalPreferences: string;
  goals: string;
  targetCustomers: string;
  workflowStatus: 'active' | 'paused';
  ceoStrategicPlan: string | null;
  ceoAnnouncements: Array<{ id: string; title: string; message: string; date: string }>;
  isDemoSeeded: boolean;
  ceoActivatedAt: string | null;
  createdAt: string;
}

export interface Department {
  id: number;
  companyId: number;
  name: string;
  slug: string;
  code: string;
  description: string;
  objectives: string;
  headAgentId: number | null;
  teamLeadAgentId: number | null;
  budgetAllocated: string;
  isRecommended: boolean;
  kpiSummary: string | null;
}

export interface Agent {
  id: number;
  companyId: number;
  departmentId: number | null;
  employeeCode: string;
  name: string;
  designation: string;
  tier: 'founder' | 'ceo' | 'executive' | 'head' | 'lead' | 'employee';
  managerAgentId: number | null;
  responsibilities: string;
  skills: string[];
  systemPrompt: string;
  status: 'active' | 'inactive' | 'busy';
  currentTaskSummary: string | null;
  performanceHistory: Array<{ period: string; note: string; rating: string }>;
}

export interface Project {
  id: number;
  companyId: number;
  departmentId: number | null;
  ownerAgentId: number | null;
  name: string;
  description: string;
  status: string;
  priority: string;
  progress: number;
  targetDate: string | null;
}

export interface Task {
  id: number;
  companyId: number;
  projectId: number | null;
  departmentId: number | null;
  assigneeAgentId: number | null;
  reviewerAgentId: number | null;
  title: string;
  description: string;
  status: 'pending' | 'assigned' | 'in_progress' | 'under_review' | 'blocked' | 'completed' | 'rejected';
  priority: 'low' | 'medium' | 'high' | 'critical';
  dueDate: string | null;
  resultOutput: string | null;
  reviewNotes: string | null;
  updatedAt: string;
}

export interface Meeting {
  id: number;
  companyId: number;
  departmentId: number | null;
  title: string;
  meetingType: 'board' | 'department' | 'cross_department' | 'emergency';
  topic: string;
  agenda: string[];
  participantAgentIds: number[];
  status: 'scheduled' | 'active' | 'completed';
  summary: string | null;
  minutes: string | null;
  actionItems: Array<{ item: string; owner: string; dueDate: string; status: string }>;
  createdAt: string;
}

export interface MeetingMessage {
  id: number;
  meetingId: number;
  senderType: 'founder' | 'agent';
  senderAgentId: number | null;
  senderName: string;
  senderRole: string;
  stance: string | null;
  content: string;
  createdAt: string;
}

export interface Communication {
  id: number;
  companyId: number;
  senderName: string;
  receiverLabel: string;
  messageType: string;
  priority: string;
  content: string;
  responseStatus: string;
  hopCount: number;
  createdAt: string;
}

export interface Approval {
  id: number;
  companyId: number;
  requestedByName: string;
  category: string;
  title: string;
  description: string;
  estimatedAmount: string | null;
  status: 'pending' | 'approved' | 'rejected';
  decisionNotes: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface Artifact {
  id: number;
  companyId: number;
  projectId: number | null;
  createdByName: string;
  artifactType: string;
  title: string;
  content: string;
  language: string | null;
  reviewStatus: string;
  isExecuted: boolean;
  createdAt: string;
}

export interface SalesLead {
  id: number;
  companyId: number;
  contactName: string;
  organization: string;
  email: string | null;
  industry: string | null;
  stage: string;
  estimatedValue: string;
  leadScore: number | null;
  ownerAgentName: string | null;
  outreachDraft: string | null;
  notes: string | null;
  nextFollowUp: string | null;
  isDemo: boolean;
}

export interface MarketingCampaign {
  id: number;
  companyId: number;
  name: string;
  channel: string;
  targetAudience: string;
  objective: string;
  status: string;
  budgetEstimate: string | null;
  contentDraft: string | null;
  seoKeywords: string[];
  performanceNotes: string | null;
  isSimulated: boolean;
}

export interface FinancialRecord {
  id: number;
  companyId: number;
  departmentId: number | null;
  recordType: string;
  category: string;
  title: string;
  amount: string;
  dataStatus: 'actual' | 'estimated' | 'simulated';
  period: string;
  approvalStatus: string;
  notes: string | null;
}

export interface SupportTicket {
  id: number;
  companyId: number;
  customerName: string;
  customerEmail: string | null;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: 'open' | 'in_progress' | 'escalated' | 'resolved';
  assignedAgentName: string | null;
  aiDraftResponse: string | null;
  updatedAt: string;
}

export interface HrRecord {
  id: number;
  companyId: number;
  recordType: string;
  title: string;
  candidateOrAgentName: string;
  targetRole: string;
  stage: string;
  summary: string;
  createdAt: string;
}

export interface KnowledgeDoc {
  id: number;
  companyId: number;
  docType: string;
  title: string;
  content: string;
  allowedDepartments: string[];
  authorName: string;
  createdAt: string;
}

export interface CompanyReport {
  id: number;
  companyId: number;
  reportType: string;
  title: string;
  summary: string;
  content: string;
  recommendations: string[];
  generatedByName: string;
  isAiGenerated: boolean;
  createdAt: string;
}

export interface ActivityLog {
  id: number;
  actorType: string;
  actorName: string;
  action: string;
  entityType: string;
  details: string;
  level: string;
  createdAt: string;
}

export interface AgentExecution {
  id: number;
  agentName: string;
  workflowName: string;
  status: string;
  inputSummary: string;
  outputSummary: string | null;
  durationMs: number | null;
  retryCount: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface OverviewData {
  company: Company;
  metrics: {
    totalAgents: number;
    activeAgents: number;
    departments: number;
    activeProjects: number;
    pendingTasks: number;
    completedTasks: number;
    activeMeetings: number;
    pendingApprovals: number;
    totalPipelineValue: number;
    simulatedBudgetTotal: number;
  };
  deptPerformance: Array<{
    id: number;
    name: string;
    code: string;
    agentCount: number;
    totalTasks: number;
    completedTasks: number;
    budgetAllocated: number;
  }>;
  pipelineByStage: Array<{
    stage: string;
    count: number;
    value: number;
  }>;
  recentActivities: ActivityLog[];
  pendingApprovalsList: Approval[];
}

export interface Phase2Limits {
  maxChainHops: number;
  maxAgentTimeoutMs: number;
  maxRevisions: number;
  maxDynamicEmployeesPerCall: number;
}

export interface ChainStepRecord {
  hop: number;
  stage:
    | 'founder_directive'
    | 'ceo_delegation'
    | 'department_head_breakdown'
    | 'team_lead_assignment'
    | 'employee_execution'
    | 'team_lead_review'
    | 'employee_revision'
    | 'department_report'
    | 'ceo_synthesis';
  actorName: string;
  actorRole: string;
  targetName: string;
  summary: string;
  outputPreview: string;
  status: 'completed' | 'failed';
  durationMs: number;
  retryCount: number;
  communicationId?: number;
  executionId?: number;
  verdict?: string;
  isRealGemini: boolean;
}

export interface ChainRunTrace {
  companyId: number;
  directive: string;
  status: 'completed' | 'failed' | 'paused';
  department: { id: number; name: string; code: string };
  participants: {
    ceo: string;
    head: string;
    lead: string;
    employee: string;
  };
  taskId: number | null;
  taskStatus: string | null;
  reviewVerdict: string | null;
  revisionCount: number;
  reportId: number | null;
  approvalId: number | null;
  totalDurationMs: number;
  steps: ChainStepRecord[];
  errorMessage?: string;
}

export interface WorkflowLimitsSnapshot {
  limits: Phase2Limits;
  departmentCount: number;
  standardDepartmentTarget: number;
  missingStandardDepartments: Array<{ name: string; code: string; slug: string }>;
  agentCount: number;
  busyAgentCount: number;
  recentExecutions: AgentExecution[];
}

export interface ExecutionCapabilities {
  activeMode: 'external_worker' | 'sandboxed_allowlist' | 'unavailable';
  externalWorkerConfigured: boolean;
  localSandboxEnabled: boolean;
  dockerAvailable: boolean;
  nodeVersion: string | null;
  npmAvailable: boolean;
  pythonVersion: string | null;
  pythonHasPip: boolean;
  pythonHasFastApi: boolean;
  pythonHasPytest: boolean;
  gitVersion: string | null;
  limitations: string[];
}

export interface DevProject {
  id: number;
  companyId: number;
  slug: string;
  name: string;
  idea: string;
  requirementsOverride: string | null;
  techStack: string;
  status: 'queued' | 'running' | 'paused' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  currentStage: string | null;
  workspaceRelPath: string;
  executionMode: string;
  previewUrl: string | null;
  previewStatus: string;
  healthStatus: string;
  maxToolCallsPerStep: number;
  maxDebugRetries: number;
  totalToolCalls: number;
  totalInputChars: number;
  totalOutputChars: number;
  estimatedCostUsd: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DevWorkflowStep {
  id: number;
  devProjectId: number;
  stageKey: string;
  title: string;
  agentName: string;
  agentRole: string;
  parallelGroup: number;
  dependsOnKeys: string[];
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'awaiting_approval' | 'cancelled';
  attemptCount: number;
  maxAttempts: number;
  inputSummary: string | null;
  outputSummary: string | null;
  checkpointJson: Record<string, unknown>;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface DevToolCall {
  id: number;
  stepId: number | null;
  agentName: string;
  toolName: string;
  argsJson: Record<string, unknown>;
  resultJson: Record<string, unknown>;
  status: string;
  durationMs: number;
  createdAt: string;
}

export interface DevFileMeta {
  id: number;
  relPath: string;
  version: number;
  sizeBytes: number;
  sha256: string;
  authorAgent: string;
  changeSummary: string | null;
  updatedAt: string;
}

export interface DevCommandRun {
  id: number;
  agentName: string;
  commandLabel: string;
  binary: string;
  argsJson: string[];
  cwdRel: string;
  executionMode: string;
  exitCode: number | null;
  stdout: string | null;
  stderr: string | null;
  durationMs: number;
  status: string;
  createdAt: string;
}

export interface DevTestResult {
  id: number;
  runType: string;
  suiteName: string;
  status: 'passed' | 'failed' | 'not_run' | 'unavailable';
  passedCount: number;
  failedCount: number;
  output: string | null;
  createdAt: string;
}

export interface DevPreviewSession {
  id: number;
  status: string;
  executionMode: string;
  backendPort: number | null;
  frontendPort: number | null;
  previewUrl: string | null;
  healthEndpoint: string | null;
  lastHealthStatus: string | null;
  logs: string | null;
  createdAt: string;
}

export interface DevEvent {
  id: number;
  eventType: string;
  agentName: string;
  stageKey: string | null;
  summary: string;
  payloadJson: Record<string, unknown>;
  createdAt: string;
}

export interface DevApiUsage {
  id: number;
  agentName: string;
  model: string;
  operation: string;
  inputChars: number;
  outputChars: number;
  durationMs: number;
  retryCount: number;
  status: string;
  errorMessage: string | null;
  estimatedCostUsd: string;
  createdAt: string;
}

export interface DevProjectSnapshot {
  project: DevProject;
  steps: DevWorkflowStep[];
  files: DevFileMeta[];
  diskFiles: Array<{ relPath: string; sizeBytes: number; isDir: boolean }>;
  commandRuns: DevCommandRun[];
  testResults: DevTestResult[];
  toolCalls: DevToolCall[];
  previews: DevPreviewSession[];
  events: DevEvent[];
  usage: DevApiUsage[];
  capabilities: ExecutionCapabilities;
}

export type ServiceHealthState = 'ready' | 'degraded' | 'unavailable' | 'optional_unconfigured';

export interface InfraCheckItem {
  key: 'ollama' | 'gemini' | 'database' | 'execution_provider' | 'docker' | 'workspace' | 'auth' | 'background_queue';
  label: string;
  status: ServiceHealthState;
  requiredForCore: boolean;
  requiredForCodeExec: boolean;
  summary: string;
  details: string[];
  resolution: string | null;
  commandHint?: string;
}

export interface ExecutionProviderStatus {
  id: 'local_docker' | 'self_hosted_worker' | 'external_sandbox';
  label: string;
  configured: boolean;
  available: boolean;
  active: boolean;
  isolated: boolean;
  reason: string;
  setupHint: string;
  capabilities: {
    dockerCli: boolean;
    dockerDaemon: boolean;
    workerReachable: boolean;
    pythonFastApi: boolean;
    pytest: boolean;
    npmBuild: boolean;
    livePreview: boolean;
  };
}

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  sizeGb: number;
  modifiedAt: string;
  parameterSize?: string;
  family?: string;
  supportsCoding: boolean;
  isEmbedding: boolean;
}

export interface OllamaStatus {
  installed: boolean;
  reachable: boolean;
  baseUrl: string;
  version: string | null;
  models: OllamaModelInfo[];
  selectedModel: string;
  recommendedModels: string[];
  error: string | null;
}

export interface HardwareSummary {
  platform: string;
  arch: string;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  recommendedProfile: 'low_memory' | 'balanced' | 'high_performance';
  activeProfile: {
    id: 'low_memory' | 'balanced' | 'high_performance';
    label: string;
    maxConcurrentInference: number;
    maxWorkerConcurrency: number;
    contextWindow: number;
    sequentialAgents: boolean;
    recommendedModels: string[];
    description: string;
  };
}

export interface LocalAiSettings {
  providerMode: 'auto' | 'ollama' | 'managed_platform';
  ollamaBaseUrl: string;
  selectedModel: string;
  embeddingModel: string;
  executionProfile: 'auto' | 'low_memory' | 'balanced' | 'high_performance';
}

export interface InfrastructureReport {
  checkedAt: string;
  overallCoreReady: boolean;
  codeExecutionReady: boolean;
  isolatedExecutionReady: boolean;
  requestedProvider: string;
  activeProviderId: string | null;
  aiProvider: {
    mode: 'auto' | 'ollama' | 'managed_platform';
    active: 'ollama' | 'managed_platform' | 'unavailable';
    model: string;
    reason: string;
    ollamaReachable: boolean;
    managedAvailable: boolean;
  };
  aiSettings: LocalAiSettings;
  ollama: OllamaStatus;
  hardware: HardwareSummary;
  queueStats: { active: number; queued: number };
  checks: InfraCheckItem[];
  providers: ExecutionProviderStatus[];
  envPresence: {
    geminiApiKey: boolean;
    databaseUrlOrCloudSql: boolean;
    executionProvider: string;
    executionWorkerUrl: boolean;
    executionWorkerToken: boolean;
    jwtSecret: boolean;
    internalServiceSecret: boolean;
    redisUrl: boolean;
  };
}



