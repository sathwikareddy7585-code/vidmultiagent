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
  | 'settings';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: string;
}

export interface Company {
  id: number;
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
