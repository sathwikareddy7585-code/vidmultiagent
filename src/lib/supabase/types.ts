// Strongly-typed Supabase PostgreSQL domain models for AutoCompany

export interface SbUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: 'founder' | 'member';
  theme: 'dark' | 'light';
  isAnonymous: boolean;
  defaultCompanyId?: string;
  activeCompanyId?: string;
  accountStatus?: 'active' | 'suspended';
  emailVerified?: boolean;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbCompany {
  id: string;
  ownerId: string;
  name: string;
  industry: string;
  description?: string;
  objectives?: string;
  initialIdea?: string;
  companySize?: string;
  operationalPreferences?: string;
  goals?: string;
  targetCustomers?: string;
  workflowStatus: 'active' | 'paused';
  ceoStrategicPlan?: string;
  initialized: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SbDepartment {
  id: string;
  companyId: string;
  ownerId: string;
  name: string;
  slug: string;
  code: string;
  description?: string;
  objectives?: string;
  headAgentId?: string;
  teamLeadAgentId?: string;
  budgetAllocated?: number;
  kpiSummary?: string;
  status: 'active' | 'paused';
  createdAt: string;
  updatedAt: string;
}

export interface SbAgent {
  id: string;
  companyId: string;
  ownerId: string;
  departmentId?: string;
  employeeCode: string;
  name: string;
  designation: string;
  tier: 'founder' | 'ceo' | 'executive' | 'head' | 'lead' | 'employee';
  managerAgentId?: string;
  responsibilities?: string;
  skills?: string[];
  systemPrompt?: string;
  status: 'active' | 'inactive' | 'busy';
  currentTaskSummary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbProject {
  id: string;
  companyId: string;
  ownerId: string;
  departmentId?: string;
  ownerAgentId?: string;
  name: string;
  description?: string;
  techStack?: string;
  status: 'planned' | 'active' | 'paused' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'critical';
  progress: number;
  currentStage?: string;
  targetDate?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbTask {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  departmentId?: string;
  assigneeAgentId?: string;
  reviewerAgentId?: string;
  claimedByUid?: string;
  title: string;
  description?: string;
  status: 'pending' | 'assigned' | 'in_progress' | 'under_review' | 'blocked' | 'completed' | 'rejected' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'critical';
  dependsOnTaskIds?: string[];
  dueDate?: string;
  resultOutput?: string;
  reviewNotes?: string;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SbWorkflow {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  name: string;
  mode: 'phase4' | 'chain_of_command';
  status: 'queued' | 'running' | 'paused' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  currentStage?: string;
  checkpoint?: string;
  retryCount: number;
  maxRetries: number;
  leaseHolder?: string;
  leaseExpiresAt?: string | null;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbWorkflowStep {
  id: string;
  companyId: string;
  projectId: string;
  workflowId: string;
  ownerId: string;
  stepKey: string;
  stepOrder: number;
  assignedAgent?: string;
  status: 'pending' | 'running' | 'review' | 'completed' | 'failed' | 'paused' | 'cancelled';
  attemptCount: number;
  checkpoint?: string;
  outputJson?: Record<string, unknown> | null;
  errorMessage?: string;
  durationMs?: number;
  leaseHolder?: string;
  leaseExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SbArtifact {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  title: string;
  artifactType: 'code' | 'document' | 'schema' | 'design' | 'report' | 'zip_ref';
  path?: string;
  contentPreview?: string;
  sha256?: string;
  sizeBytes: number;
  version: number;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbExecutionLog {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  stage?: string;
  actorName?: string;
  level: 'info' | 'warning' | 'error';
  message: string;
  durationMs?: number;
  createdAt: string;
}

export interface SbTestResult {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  suiteName: string;
  runType: 'syntax' | 'unit_test' | 'security_scan' | 'integration';
  status: 'passed' | 'failed' | 'not_run' | 'unavailable';
  passedCount: number;
  failedCount: number;
  output?: string;
  createdAt: string;
}

export interface SbMessage {
  id: string;
  companyId: string;
  ownerId: string;
  channel?: string;
  senderName: string;
  receiverLabel: string;
  messageType: 'directive' | 'delegation' | 'report' | 'review' | 'announcement' | 'chat';
  priority: 'low' | 'medium' | 'high' | 'critical';
  content: string;
  relatedMeetingId?: string;
  createdAt: string;
}

export interface SbMeeting {
  id: string;
  companyId: string;
  ownerId: string;
  title: string;
  meetingType: 'board' | 'department' | 'cross_department' | 'emergency';
  topic?: string;
  status: 'scheduled' | 'active' | 'completed' | 'cancelled';
  summary?: string;
  agenda?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SbDecision {
  id: string;
  companyId: string;
  ownerId: string;
  title: string;
  rationale?: string;
  decidedByName: string;
  decidedByUid?: string;
  category?: string;
  impact: 'low' | 'medium' | 'high' | 'critical';
  createdAt: string;
}

export interface SbApproval {
  id: string;
  companyId: string;
  ownerId: string;
  requestedByType: 'agent' | 'member';
  requestedByUid?: string;
  requestedByName: string;
  category: string;
  actionKey?: string;
  title: string;
  description?: string;
  estimatedAmount?: number;
  status: 'pending' | 'approved' | 'rejected';
  decidedByUid?: string;
  decisionNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbCompanyMemory {
  id: string;
  companyId: string;
  ownerId: string;
  memoryType: 'decision' | 'policy' | 'architecture' | 'lesson' | 'fact';
  title: string;
  content: string;
  tags?: string[];
  authorName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbReport {
  id: string;
  companyId: string;
  ownerId: string;
  departmentId?: string;
  projectId?: string;
  reportType: 'executive' | 'department' | 'board' | 'qa' | 'finance' | 'operations';
  title: string;
  summary?: string;
  contentMarkdown: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

export interface SbNotification {
  id: string;
  companyId: string;
  ownerId: string;
  recipientUid: string;
  title: string;
  message?: string;
  severity: 'info' | 'warning' | 'error' | 'success';
  read: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SbUsageRecord {
  id: string;
  companyId: string;
  ownerId: string;
  category: 'ai_call' | 'db_write' | 'build_run' | 'export';
  model?: string;
  operation: string;
  inputChars?: number;
  outputChars?: number;
  status: 'ok' | 'rate_limited' | 'failed';
  createdAt: string;
}

export interface SbAuditLog {
  id: string;
  companyId: string;
  ownerId: string;
  actorUid?: string;
  actorName: string;
  actorType: 'founder' | 'member' | 'agent' | 'system';
  action: string;
  entityType: string;
  entityId?: string;
  details?: string;
  level: 'info' | 'warning' | 'error';
  createdAt: string;
}

export interface SupabaseReadinessCheck {
  key:
    | 'config'
    | 'anonymous_auth'
    | 'postgres_connection'
    | 'schema_rls'
    | 'realtime'
    | 'company_initialized'
    | 'agents_ready'
    | 'projects_ready'
    | 'native_ai'
    | 'worker_mode'
    | 'vercel_readiness';
  label: string;
  status: 'ready' | 'limited' | 'pending' | 'unavailable';
  summary: string;
  detail?: string;
}

export interface SupabaseReadinessReport {
  checkedAt: string;
  projectRef: string;
  checks: SupabaseReadinessCheck[];
  counts: {
    companies: number;
    departments: number;
    agents: number;
    projects: number;
    approvalsPending: number;
  };
}
