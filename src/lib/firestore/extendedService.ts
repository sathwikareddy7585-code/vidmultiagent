import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import { clampStr, LIMITS, makeDocId, sanitizeId } from './constants.ts';
import type { FsTimestamp } from './types.ts';

function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Please sign in first.');
  return uid;
}

// ---------- Types (synchronized with firebase-blueprint.json & firestore.rules) ----------

export interface FsAgentSession {
  id: string;
  companyId: string;
  ownerId: string;
  agentId: string;
  projectId?: string;
  contextSummary?: string;
  status: 'active' | 'idle' | 'closed';
  messageCount: number;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsCompanyPolicy {
  id: string;
  companyId: string;
  ownerId: string;
  key: string;
  title: string;
  description?: string;
  enforcement: 'mandatory' | 'advisory';
  enabled: boolean;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsCompanySetting {
  id: string;
  companyId: string;
  ownerId: string;
  settingKey: string;
  valueJson: string;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsProjectRequirement {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  title: string;
  description?: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'draft' | 'approved' | 'implemented' | 'deferred';
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsProjectMilestone {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
  progress: number;
  targetDate?: string;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsWorkflowStep {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  workflowId: string;
  stepKey: string;
  assignedAgent?: string;
  status: 'pending' | 'running' | 'review' | 'completed' | 'failed' | 'paused' | 'cancelled';
  attemptCount: number;
  checkpoint?: string;
  errorMessage?: string;
  leaseHolder?: string;
  leaseExpiresAt?: FsTimestamp;
  createdAt: FsTimestamp;
  updatedAt: FsTimestamp;
}

export interface FsArtifactVersion {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  artifactId: string;
  version: number;
  contentPreview?: string;
  changeSummary?: string;
  authorName?: string;
  createdAt: FsTimestamp;
}

export interface FsProjectReview {
  id: string;
  companyId: string;
  projectId: string;
  ownerId: string;
  reviewType: 'qa' | 'security' | 'architecture' | 'executive';
  reviewerName: string;
  status: 'passed' | 'changes_requested' | 'blocked';
  summary: string;
  createdAt: FsTimestamp;
}

// ---------- Agent Sessions ----------

export async function upsertAgentSession(input: {
  companyId: string;
  sessionId?: string;
  agentId: string;
  projectId?: string;
  contextSummary?: string;
  status?: 'active' | 'idle' | 'closed';
  messageCount?: number;
}): Promise<string> {
  const uid = requireUid();
  const id = input.sessionId ? sanitizeId(input.sessionId, 'sess') : makeDocId('sess');
  const path = `companies/${input.companyId}/agent_sessions/${id}`;
  try {
    const ref = doc(db, 'companies', input.companyId, 'agent_sessions', id);
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      ownerId: uid,
      agentId: sanitizeId(input.agentId, 'agent'),
      status: input.status ?? 'active',
      messageCount: Math.max(0, Math.min(5000, Number(input.messageCount ?? 0))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.projectId) payload.projectId = sanitizeId(input.projectId, 'proj');
    if (input.contextSummary !== undefined) {
      payload.contextSummary = clampStr(input.contextSummary, 8000);
    }
    await setDoc(ref, payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeAgentSessions(
  companyId: string,
  onChange: (items: FsAgentSession[]) => void,
  maxItems = 30,
): Unsubscribe {
  const path = `companies/${companyId}/agent_sessions`;
  return onSnapshot(
    query(collection(db, path), orderBy('updatedAt', 'desc'), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsAgentSession)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Company Policies & Settings (Founder/Admin writes) ----------

export async function saveCompanyPolicy(input: {
  companyId: string;
  policyId?: string;
  key: string;
  title: string;
  description?: string;
  enforcement: 'mandatory' | 'advisory';
  enabled: boolean;
}): Promise<string> {
  const uid = requireUid();
  const id = input.policyId ? sanitizeId(input.policyId, 'pol') : sanitizeId(`pol_${input.key}`, 'pol');
  const path = `companies/${input.companyId}/policies/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      ownerId: uid,
      key: clampStr(input.key, 80),
      title: clampStr(input.title, 160),
      enforcement: input.enforcement,
      enabled: Boolean(input.enabled),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.description !== undefined) {
      payload.description = clampStr(input.description, 2000);
    }
    await setDoc(doc(db, 'companies', input.companyId, 'policies', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveCompanySetting(input: {
  companyId: string;
  settingKey: string;
  value: Record<string, unknown> | string | number | boolean;
}): Promise<string> {
  const uid = requireUid();
  const id = sanitizeId(`set_${input.settingKey}`, 'set');
  const path = `companies/${input.companyId}/settings/${id}`;
  try {
    await setDoc(doc(db, 'companies', input.companyId, 'settings', id), {
      id,
      companyId: input.companyId,
      ownerId: uid,
      settingKey: clampStr(input.settingKey, 80),
      valueJson: clampStr(JSON.stringify(input.value), 8000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------- Project Requirements & Milestones ----------

export async function createRequirement(input: {
  companyId: string;
  projectId: string;
  title: string;
  description?: string;
  priority?: 'low' | 'medium' | 'high' | 'critical';
  status?: 'draft' | 'approved' | 'implemented' | 'deferred';
}): Promise<string> {
  const uid = requireUid();
  const id = makeDocId('req');
  const path = `companies/${input.companyId}/projects/${input.projectId}/requirements/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      projectId: input.projectId,
      ownerId: uid,
      title: clampStr(input.title, 200),
      priority: input.priority ?? 'medium',
      status: input.status ?? 'draft',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.description !== undefined) payload.description = clampStr(input.description, 4000);
    await setDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'requirements', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createMilestone(input: {
  companyId: string;
  projectId: string;
  title: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'blocked';
  progress?: number;
  targetDate?: string;
}): Promise<string> {
  const uid = requireUid();
  const id = makeDocId('ms');
  const path = `companies/${input.companyId}/projects/${input.projectId}/milestones/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      projectId: input.projectId,
      ownerId: uid,
      title: clampStr(input.title, 200),
      status: input.status ?? 'pending',
      progress: Math.max(0, Math.min(100, Number(input.progress ?? 0))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.targetDate) payload.targetDate = clampStr(input.targetDate, 40);
    await setDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'milestones', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Checkpointed Workflow Steps with Transactional Lease Claim ----------

export async function createWorkflowStep(input: {
  companyId: string;
  projectId: string;
  workflowId: string;
  stepKey: string;
  assignedAgent?: string;
}): Promise<string> {
  const uid = requireUid();
  const id = makeDocId('wstep');
  const path = `companies/${input.companyId}/projects/${input.projectId}/workflow_steps/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      projectId: input.projectId,
      ownerId: uid,
      workflowId: sanitizeId(input.workflowId, 'wf'),
      stepKey: clampStr(input.stepKey, 80),
      status: 'pending',
      attemptCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.assignedAgent) payload.assignedAgent = clampStr(input.assignedAgent, 120);
    await setDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'workflow_steps', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function claimWorkflowStepTransactional(input: {
  companyId: string;
  projectId: string;
  stepId: string;
  leaseDurationMs?: number;
}): Promise<{ claimed: boolean; reason?: string }> {
  const uid = requireUid();
  const leaseMs = input.leaseDurationMs ?? 120_000;
  const path = `companies/${input.companyId}/projects/${input.projectId}/workflow_steps/${input.stepId}`;
  const ref = doc(db, 'companies', input.companyId, 'projects', input.projectId, 'workflow_steps', input.stepId);

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return { claimed: false, reason: 'Step not found.' };
      const data = snap.data() as FsWorkflowStep;
      if (data.status === 'completed' || data.status === 'cancelled') {
        return { claimed: false, reason: `Step is already ${data.status}.` };
      }
      if (data.status === 'running' && data.leaseExpiresAt instanceof Timestamp) {
        if (data.leaseExpiresAt.toMillis() > Date.now() && data.leaseHolder !== uid) {
          return { claimed: false, reason: 'Step is actively leased by another session.' };
        }
      }
      if (data.attemptCount >= 20) {
        return { claimed: false, reason: 'Maximum step attempt count reached.' };
      }

      tx.update(ref, {
        status: 'running',
        attemptCount: data.attemptCount + 1,
        leaseHolder: uid,
        leaseExpiresAt: Timestamp.fromMillis(Date.now() + leaseMs),
        updatedAt: serverTimestamp(),
      });
      return { claimed: true };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function completeWorkflowStep(input: {
  companyId: string;
  projectId: string;
  stepId: string;
  status: 'review' | 'completed' | 'failed' | 'paused' | 'cancelled';
  checkpoint?: string;
  errorMessage?: string;
}): Promise<void> {
  const path = `companies/${input.companyId}/projects/${input.projectId}/workflow_steps/${input.stepId}`;
  try {
    const patch: Record<string, unknown> = {
      status: input.status,
      updatedAt: serverTimestamp(),
    };
    if (input.checkpoint !== undefined) patch.checkpoint = clampStr(input.checkpoint, 8000);
    if (input.errorMessage !== undefined) patch.errorMessage = clampStr(input.errorMessage, 2000);
    await updateDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'workflow_steps', input.stepId), patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------- Artifact Version History & Reviews (immutable append-only) ----------

export async function appendArtifactVersion(input: {
  companyId: string;
  projectId: string;
  artifactId: string;
  version: number;
  contentPreview?: string;
  changeSummary?: string;
  authorName?: string;
}): Promise<string> {
  const uid = requireUid();
  const id = makeDocId('aver');
  const path = `companies/${input.companyId}/projects/${input.projectId}/artifact_versions/${id}`;
  try {
    const payload: Record<string, unknown> = {
      id,
      companyId: input.companyId,
      projectId: input.projectId,
      ownerId: uid,
      artifactId: sanitizeId(input.artifactId, 'art'),
      version: Math.max(1, Math.floor(input.version)),
      createdAt: serverTimestamp(),
    };
    if (input.contentPreview !== undefined) payload.contentPreview = clampStr(input.contentPreview, 64000);
    if (input.changeSummary !== undefined) payload.changeSummary = clampStr(input.changeSummary, 500);
    if (input.authorName !== undefined) payload.authorName = clampStr(input.authorName, 120);
    await setDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'artifact_versions', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function appendProjectReview(input: {
  companyId: string;
  projectId: string;
  reviewType: 'qa' | 'security' | 'architecture' | 'executive';
  reviewerName: string;
  status: 'passed' | 'changes_requested' | 'blocked';
  summary: string;
}): Promise<string> {
  const uid = requireUid();
  const id = makeDocId('rev');
  const path = `companies/${input.companyId}/projects/${input.projectId}/reviews/${id}`;
  try {
    await setDoc(doc(db, 'companies', input.companyId, 'projects', input.projectId, 'reviews', id), {
      id,
      companyId: input.companyId,
      projectId: input.projectId,
      ownerId: uid,
      reviewType: input.reviewType,
      reviewerName: clampStr(input.reviewerName, 120),
      status: input.status,
      summary: clampStr(input.summary, 4000),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Authorized Company Export Bundle ----------

export async function exportCompanyDataSnapshot(companyId: string, maxPerCollection = LIMITS.LIST_QUERY_DEFAULT_LIMIT) {
  requireUid();
  const readCol = async (sub: string) => {
    const snap = await getDocs(query(collection(db, 'companies', companyId, sub), limit(maxPerCollection)));
    return snap.docs.map((d) => d.data());
  };
  const [departments, agents, projects, messages, decisions, approvals, memory, policies, settings, auditLogs] =
    await Promise.all([
      readCol('departments'),
      readCol('agents'),
      readCol('projects'),
      readCol('messages'),
      readCol('decisions'),
      readCol('approvals'),
      readCol('company_memory'),
      readCol('policies'),
      readCol('settings'),
      readCol('audit_logs'),
    ]);

  return {
    exportedAt: new Date().toISOString(),
    companyId,
    counts: {
      departments: departments.length,
      agents: agents.length,
      projects: projects.length,
      messages: messages.length,
      decisions: decisions.length,
      approvals: approvals.length,
      memory: memory.length,
      policies: policies.length,
      settings: settings.length,
      auditLogs: auditLogs.length,
    },
    data: { departments, agents, projects, messages, decisions, approvals, memory, policies, settings, auditLogs },
  };
}
