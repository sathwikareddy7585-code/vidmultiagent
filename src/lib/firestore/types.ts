import type { Timestamp } from 'firebase/firestore';

export type FsTimestamp = Timestamp | ReturnType<typeof import('firebase/firestore').serverTimestamp>;

export interface FsUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: 'founder' | 'member';
  theme: 'dark' | 'light';
  defaultCompanyId?: string;
  activeCompanyId?: string;
  accountStatus?: 'active' | 'suspended';
  emailVerified?: boolean;
  lastLoginAt?: FsTimestamp;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsCompany {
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
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsCompanyMember {
  userId: string;
  companyId: string;
  displayName: string;
  role: 'founder' | 'admin' | 'manager' | 'member' | 'viewer';
  status: 'active' | 'revoked';
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsDepartment {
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
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsAgent {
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
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsProject {
  id: string;
  companyId: string;
  ownerId: string;
  departmentId?: string;
  name: string;
  description?: string;
  techStack?: string;
  status: 'planned' | 'active' | 'paused' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'critical';
  progress: number;
  currentStage?: string;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsTask {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  departmentId?: string;
  assigneeAgentId?: string;
  claimedByUid?: string;
  title: string;
  description?: string;
  status: 'pending' | 'assigned' | 'in_progress' | 'under_review' | 'blocked' | 'completed' | 'rejected' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'critical';
  dependsOnTaskIds?: string[];
  resultOutput?: string;
  reviewNotes?: string;
  attemptCount: number;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsWorkflow {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  name: string;
  status: 'queued' | 'running' | 'paused' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  currentStage?: string;
  checkpoint?: string;
  retryCount: number;
  maxRetries: number;
  leaseHolder?: string;
  leaseExpiresAt?: FsTimestamp | null;
  errorMessage?: string;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsArtifact {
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
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsExecutionLog {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  stage?: string;
  actorName?: string;
  level: 'info' | 'warning' | 'error';
  message: string;
  durationMs?: number;
  createdAt: FsTimestamp;
}

export interface FsTestResult {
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
  createdAt: FsTimestamp;
}

export interface FsMessage {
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
  createdAt: FsTimestamp;
}

export interface FsMeeting {
  id: string;
  companyId: string;
  ownerId: string;
  title: string;
  meetingType: 'board' | 'department' | 'cross_department' | 'emergency';
  topic?: string;
  status: 'scheduled' | 'active' | 'completed' | 'cancelled';
  summary?: string;
  agenda?: string[];
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsDecision {
  id: string;
  companyId: string;
  ownerId: string;
  title: string;
  rationale?: string;
  decidedByName: string;
  decidedByUid: string;
  category?: string;
  impact: 'low' | 'medium' | 'high' | 'critical';
  createdAt: FsTimestamp;
}

export interface FsApproval {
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
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsCompanyMemory {
  id: string;
  companyId: string;
  ownerId: string;
  memoryType: 'decision' | 'policy' | 'architecture' | 'lesson' | 'fact';
  title: string;
  content: string;
  tags?: string[];
  authorName?: string;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsNotification {
  id: string;
  companyId: string;
  ownerId: string;
  recipientUid: string;
  title: string;
  message?: string;
  severity: 'info' | 'warning' | 'error' | 'success';
  read: boolean;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsUsageRecord {
  id: string;
  companyId: string;
  ownerId: string;
  category: 'ai_call' | 'firestore_write' | 'build_run' | 'export';
  model?: string;
  operation: string;
  inputChars?: number;
  outputChars?: number;
  status: 'ok' | 'rate_limited' | 'failed';
  createdAt: FsTimestamp;
}

export interface FsAuditLog {
  id: string;
  companyId: string;
  ownerId: string;
  actorUid: string;
  actorName: string;
  actorType: 'founder' | 'member' | 'agent' | 'system';
  action: string;
  entityType: string;
  entityId?: string;
  details?: string;
  level: 'info' | 'warning' | 'error';
  createdAt: FsTimestamp;
}

export interface FirebaseReadinessCheck {
  key:
    | 'config'
    | 'auth'
    | 'authorized_domain'
    | 'firestore_connection'
    | 'company_initialized'
    | 'security_rules'
    | 'app_check'
    | 'agents_ready'
    | 'projects_ready'
    | 'native_ai'
    | 'native_execution'
    | 'vercel_readiness';
  label: string;
  status: 'ready' | 'limited' | 'pending' | 'unavailable';
  summary: string;
  detail?: string;
}

export interface FirebaseReadinessReport {
  checkedAt: string;
  projectId: string;
  databaseId: string;
  planNotice: string;
  checks: FirebaseReadinessCheck[];
  counts: {
    companies: number;
    departments: number;
    agents: number;
    projects: number;
    approvalsPending: number;
  };
}
