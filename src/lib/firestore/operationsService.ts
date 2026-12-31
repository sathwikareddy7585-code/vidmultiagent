import {
  collection,
  doc,
  getDoc,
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
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import { clampStr, clampStringArray, LIMITS, makeDocId, sanitizeCode, sanitizeId, sha256Hex } from './constants.ts';
import type { FsWorkflowStep } from './extendedService.ts';
import type {
  FsAgent,
  FsApproval,
  FsArtifact,
  FsAuditLog,
  FsCompanyMemory,
  FsDecision,
  FsDepartment,
  FsExecutionLog,
  FsMeeting,
  FsMessage,
  FsNotification,
  FsProject,
  FsTask,
  FsTestResult,
  FsUsageRecord,
  FsWorkflow,
} from './types.ts';

function uid(): string {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  return user.uid;
}

// ---------- Departments ----------
export async function listDepartments(companyId: string, maxItems = 50): Promise<FsDepartment[]> {
  const path = `companies/${companyId}/departments`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(maxItems)));
    return snap.docs.map((d) => d.data() as FsDepartment);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeDepartments(
  companyId: string,
  onChange: (items: FsDepartment[]) => void,
  maxItems = 50,
): Unsubscribe {
  const path = `companies/${companyId}/departments`;
  return onSnapshot(
    query(collection(db, path), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsDepartment)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Agents ----------
export async function listAgents(companyId: string, maxItems = 100): Promise<FsAgent[]> {
  const path = `companies/${companyId}/agents`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(maxItems)));
    return snap.docs.map((d) => d.data() as FsAgent);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeAgents(
  companyId: string,
  onChange: (items: FsAgent[]) => void,
  maxItems = 100,
): Unsubscribe {
  const path = `companies/${companyId}/agents`;
  return onSnapshot(
    query(collection(db, path), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsAgent)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

export async function updateAgentStatus(
  companyId: string,
  agentId: string,
  status: FsAgent['status'],
  currentTaskSummary?: string,
): Promise<void> {
  const path = `companies/${companyId}/agents/${agentId}`;
  try {
    await updateDoc(doc(db, path), {
      status,
      currentTaskSummary: clampStr(currentTaskSummary, LIMITS.AGENT_SUMMARY_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------- Projects ----------
export async function createProject(
  companyId: string,
  input: {
    id?: string;
    departmentId?: string;
    name: string;
    description?: string;
    techStack?: string;
    priority?: FsProject['priority'];
  },
): Promise<FsProject> {
  const ownerId = uid();
  const id = input.id ? clampStr(input.id, LIMITS.ID_MAX) : makeDocId('prj');
  const path = `companies/${companyId}/projects/${id}`;
  const payload = {
    id,
    companyId,
    ownerId,
    ...(input.departmentId ? { departmentId: clampStr(input.departmentId, LIMITS.ID_MAX) } : {}),
    name: clampStr(input.name, LIMITS.PROJECT_NAME_MAX),
    description: clampStr(input.description, LIMITS.PROJECT_DESC_MAX),
    techStack: clampStr(input.techStack, LIMITS.TECH_STACK_MAX),
    status: 'planned' as const,
    priority: input.priority || 'medium',
    progress: 0,
    currentStage: 'initialized',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, path), payload);
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsProject;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listProjects(companyId: string, maxItems = 50): Promise<FsProject[]> {
  const path = `companies/${companyId}/projects`;
  try {
    const snap = await getDocs(query(collection(db, path), orderBy('updatedAt', 'desc'), limit(maxItems)));
    return snap.docs.map((d) => d.data() as FsProject);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeProjects(
  companyId: string,
  onChange: (items: FsProject[]) => void,
  maxItems = 50,
): Unsubscribe {
  const path = `companies/${companyId}/projects`;
  return onSnapshot(
    query(collection(db, path), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsProject)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Tasks (atomic claim + dependency check) ----------
export async function createTask(
  companyId: string,
  projectId: string,
  input: {
    title: string;
    description?: string;
    departmentId?: string;
    assigneeAgentId?: string;
    priority?: FsTask['priority'];
    dependsOnTaskIds?: string[];
  },
): Promise<FsTask> {
  const ownerId = uid();
  const id = makeDocId('tsk');
  const path = `companies/${companyId}/projects/${projectId}/tasks/${id}`;
  const payload = {
    id,
    companyId,
    projectId,
    ownerId,
    ...(input.departmentId ? { departmentId: clampStr(input.departmentId, LIMITS.ID_MAX) } : {}),
    ...(input.assigneeAgentId ? { assigneeAgentId: clampStr(input.assigneeAgentId, LIMITS.ID_MAX) } : {}),
    title: clampStr(input.title, LIMITS.TASK_TITLE_MAX),
    description: clampStr(input.description, LIMITS.TASK_DESC_MAX),
    status: 'pending' as const,
    priority: input.priority || 'medium',
    dependsOnTaskIds: clampStringArray(input.dependsOnTaskIds, LIMITS.TASK_DEPS_MAX, LIMITS.ID_MAX),
    attemptCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, path), payload);
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsTask;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function claimTaskTransaction(
  companyId: string,
  projectId: string,
  taskId: string,
): Promise<void> {
  const claimantUid = uid();
  const path = `companies/${companyId}/projects/${projectId}/tasks/${taskId}`;
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, path);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Task not found.');
      const task = snap.data() as FsTask;
      if (task.status === 'completed' || task.status === 'cancelled') {
        throw new Error(`Task is already ${task.status}.`);
      }
      if (task.claimedByUid && task.claimedByUid !== claimantUid && task.status === 'in_progress') {
        throw new Error('Task is currently claimed by another operator.');
      }
      for (const depId of task.dependsOnTaskIds ?? []) {
        const depSnap = await tx.get(doc(db, `companies/${companyId}/projects/${projectId}/tasks/${depId}`));
        if (depSnap.exists() && (depSnap.data() as FsTask).status !== 'completed') {
          throw new Error(`Dependency task ${depId} is not yet completed.`);
        }
      }
      tx.update(ref, {
        claimedByUid: claimantUid,
        status: 'in_progress',
        attemptCount: (task.attemptCount || 0) + 1,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeProjectTasks(
  companyId: string,
  projectId: string,
  onChange: (items: FsTask[]) => void,
  maxItems = 50,
): Unsubscribe {
  const path = `companies/${companyId}/projects/${projectId}/tasks`;
  return onSnapshot(
    query(collection(db, path), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsTask)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Workflows (checkpointing + lease expiry) ----------
export async function createWorkflow(
  companyId: string,
  projectId: string,
  input: { name: string; maxRetries?: number; currentStage?: string },
): Promise<FsWorkflow> {
  const ownerId = uid();
  const id = makeDocId('wf');
  const path = `companies/${companyId}/projects/${projectId}/workflows/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      projectId,
      ownerId,
      name: clampStr(input.name, LIMITS.WORKFLOW_NAME_MAX),
      status: 'queued',
      currentStage: clampStr(input.currentStage || 'pending', LIMITS.STAGE_MAX),
      retryCount: 0,
      maxRetries: Math.min(Math.max(input.maxRetries ?? 3, 0), 50),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsWorkflow;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function acquireWorkflowLeaseTransaction(
  companyId: string,
  projectId: string,
  workflowId: string,
  leaseSeconds = 120,
): Promise<void> {
  const holder = uid();
  const path = `companies/${companyId}/projects/${projectId}/workflows/${workflowId}`;
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, path);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Workflow not found.');
      const wf = snap.data() as FsWorkflow;
      if (wf.status === 'completed' || wf.status === 'cancelled') {
        throw new Error(`Workflow is already ${wf.status}.`);
      }
      const expiresAt = Timestamp.fromMillis(Date.now() + leaseSeconds * 1000);
      tx.update(ref, {
        status: 'running',
        leaseHolder: holder,
        leaseExpiresAt: expiresAt,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createIdempotentWorkflow(
  companyId: string,
  projectId: string,
  input: { id: string; name: string; maxRetries?: number; currentStage?: string; checkpoint?: string },
): Promise<FsWorkflow> {
  const ownerId = uid();
  const id = sanitizeId(input.id, 'wf');
  const path = `companies/${companyId}/projects/${projectId}/workflows/${id}`;
  const ref = doc(db, path);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      return existing.data() as FsWorkflow;
    }
    await setDoc(ref, {
      id,
      companyId,
      projectId,
      ownerId,
      name: clampStr(input.name, LIMITS.WORKFLOW_NAME_MAX),
      status: 'running',
      currentStage: clampStr(input.currentStage || 'initialized', LIMITS.STAGE_MAX),
      ...(input.checkpoint ? { checkpoint: clampStr(input.checkpoint, LIMITS.CHECKPOINT_MAX) } : {}),
      retryCount: 0,
      maxRetries: Math.min(Math.max(input.maxRetries ?? 2, 0), 50),
      leaseHolder: ownerId,
      leaseExpiresAt: Timestamp.fromMillis(Date.now() + 120_000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(ref);
    return snap.data() as FsWorkflow;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateWorkflowCheckpoint(
  companyId: string,
  projectId: string,
  workflowId: string,
  patch: {
    status: FsWorkflow['status'];
    currentStage?: string;
    checkpoint?: string;
    retryCount?: number;
    errorMessage?: string;
    leaseSeconds?: number;
  },
): Promise<void> {
  const holder = uid();
  const path = `companies/${companyId}/projects/${projectId}/workflows/${sanitizeId(workflowId, 'wf')}`;
  try {
    const payload: Record<string, unknown> = {
      status: patch.status,
      updatedAt: serverTimestamp(),
    };
    if (patch.currentStage !== undefined) payload.currentStage = clampStr(patch.currentStage, LIMITS.STAGE_MAX);
    if (patch.checkpoint !== undefined) payload.checkpoint = clampStr(patch.checkpoint, LIMITS.CHECKPOINT_MAX);
    if (patch.retryCount !== undefined) payload.retryCount = Math.min(Math.max(Math.round(patch.retryCount), 0), 50);
    if (patch.errorMessage !== undefined) payload.errorMessage = clampStr(patch.errorMessage, LIMITS.ERROR_MSG_MAX);
    if (patch.status === 'running') {
      payload.leaseHolder = holder;
      payload.leaseExpiresAt = Timestamp.fromMillis(Date.now() + (patch.leaseSeconds ?? 120) * 1000);
    } else {
      payload.leaseExpiresAt = null;
    }
    await updateDoc(doc(db, path), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertWorkflowStep(
  companyId: string,
  projectId: string,
  workflowId: string,
  input: {
    stepKey: string;
    assignedAgent?: string;
    status: FsWorkflowStep['status'];
    attemptCount: number;
    checkpoint?: string;
    errorMessage?: string;
  },
): Promise<void> {
  const ownerId = uid();
  const safeWfId = sanitizeId(workflowId, 'wf');
  const safeStepKey = clampStr(input.stepKey, 80);
  const stepId = sanitizeId(`${safeWfId}_${safeStepKey}`, 'stp');
  const path = `companies/${companyId}/projects/${projectId}/workflow_steps/${stepId}`;
  const ref = doc(db, path);
  try {
    const existing = await getDoc(ref);
    const attemptCount = Math.min(Math.max(Math.round(input.attemptCount), 0), 20);
    if (!existing.exists()) {
      await setDoc(ref, {
        id: stepId,
        companyId,
        projectId,
        ownerId,
        workflowId: safeWfId,
        stepKey: safeStepKey,
        ...(input.assignedAgent ? { assignedAgent: clampStr(input.assignedAgent, LIMITS.DISPLAY_NAME_MAX) } : {}),
        status: input.status,
        attemptCount,
        ...(input.checkpoint !== undefined ? { checkpoint: clampStr(input.checkpoint, LIMITS.CHECKPOINT_MAX) } : {}),
        ...(input.errorMessage !== undefined ? { errorMessage: clampStr(input.errorMessage, LIMITS.ERROR_MSG_MAX) } : {}),
        leaseHolder: ownerId,
        leaseExpiresAt: input.status === 'running' ? Timestamp.fromMillis(Date.now() + 90_000) : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const update: Record<string, unknown> = {
        status: input.status,
        attemptCount,
        updatedAt: serverTimestamp(),
      };
      if (input.assignedAgent !== undefined) update.assignedAgent = clampStr(input.assignedAgent, LIMITS.DISPLAY_NAME_MAX);
      if (input.checkpoint !== undefined) update.checkpoint = clampStr(input.checkpoint, LIMITS.CHECKPOINT_MAX);
      if (input.errorMessage !== undefined) update.errorMessage = clampStr(input.errorMessage, LIMITS.ERROR_MSG_MAX);
      if (input.status === 'running') {
        update.leaseHolder = ownerId;
        update.leaseExpiresAt = Timestamp.fromMillis(Date.now() + 90_000);
      } else {
        update.leaseExpiresAt = null;
      }
      await updateDoc(ref, update);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listWorkflowsForProject(
  companyId: string,
  projectId: string,
  maxItems = 15,
): Promise<FsWorkflow[]> {
  const path = `companies/${companyId}/projects/${projectId}/workflows`;
  try {
    const snap = await getDocs(query(collection(db, path), orderBy('updatedAt', 'desc'), limit(maxItems)));
    return snap.docs.map((d) => d.data() as FsWorkflow);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listWorkflowSteps(
  companyId: string,
  projectId: string,
  workflowId: string,
  maxItems = 30,
): Promise<FsWorkflowStep[]> {
  const path = `companies/${companyId}/projects/${projectId}/workflow_steps`;
  try {
    const snap = await getDocs(
      query(collection(db, path), where('workflowId', '==', sanitizeId(workflowId, 'wf')), limit(maxItems)),
    );
    return snap.docs.map((d) => d.data() as FsWorkflowStep);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertIdempotentTask(
  companyId: string,
  projectId: string,
  taskId: string,
  input: {
    title: string;
    description?: string;
    departmentId?: string;
    assigneeAgentId?: string;
    priority?: FsTask['priority'];
    status: FsTask['status'];
    resultOutput?: string;
    reviewNotes?: string;
    attemptCount?: number;
  },
): Promise<void> {
  const ownerId = uid();
  const safeTaskId = sanitizeId(taskId, 'tsk');
  const path = `companies/${companyId}/projects/${projectId}/tasks/${safeTaskId}`;
  const ref = doc(db, path);
  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      await setDoc(ref, {
        id: safeTaskId,
        companyId,
        projectId,
        ownerId,
        ...(input.departmentId ? { departmentId: clampStr(input.departmentId, LIMITS.ID_MAX) } : {}),
        ...(input.assigneeAgentId ? { assigneeAgentId: clampStr(input.assigneeAgentId, LIMITS.ID_MAX) } : {}),
        title: clampStr(input.title, LIMITS.TASK_TITLE_MAX),
        description: clampStr(input.description, LIMITS.TASK_DESC_MAX),
        status: input.status,
        priority: input.priority || 'high',
        dependsOnTaskIds: [],
        ...(input.resultOutput ? { resultOutput: clampStr(input.resultOutput, LIMITS.TASK_OUTPUT_MAX) } : {}),
        ...(input.reviewNotes ? { reviewNotes: clampStr(input.reviewNotes, LIMITS.TASK_REVIEW_MAX) } : {}),
        attemptCount: Math.min(Math.max(Math.round(input.attemptCount ?? 1), 0), 100),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const prev = existing.data() as FsTask;
      if (prev.status === 'completed' || prev.status === 'cancelled') return;
      await updateDoc(ref, {
        status: input.status,
        ...(input.resultOutput !== undefined ? { resultOutput: clampStr(input.resultOutput, LIMITS.TASK_OUTPUT_MAX) } : {}),
        ...(input.reviewNotes !== undefined ? { reviewNotes: clampStr(input.reviewNotes, LIMITS.TASK_REVIEW_MAX) } : {}),
        attemptCount: Math.min(Math.max(Math.round(input.attemptCount ?? (prev.attemptCount || 0) + 1), 0), 100),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createDynamicAgent(
  companyId: string,
  input: {
    departmentId: string;
    managerAgentId?: string;
    name: string;
    designation: string;
    responsibilities: string;
    skills?: string[];
    systemPrompt?: string;
  },
): Promise<FsAgent> {
  const ownerId = uid();
  const id = makeDocId('emp');
  const employeeCode = sanitizeCode(`DYN_${Math.floor(100 + Math.random() * 899)}`);
  const path = `companies/${companyId}/agents/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId,
      departmentId: sanitizeId(input.departmentId, 'dept'),
      employeeCode,
      name: clampStr(input.name, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(input.designation, LIMITS.DISPLAY_NAME_MAX),
      tier: 'employee',
      ...(input.managerAgentId ? { managerAgentId: sanitizeId(input.managerAgentId, 'agent') } : {}),
      responsibilities: clampStr(input.responsibilities, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(input.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      systemPrompt: clampStr(
        input.systemPrompt || `You are ${input.name}, ${input.designation}. Responsibilities: ${input.responsibilities}`,
        LIMITS.AGENT_PROMPT_MAX,
      ),
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsAgent;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Artifacts (size guard < 950KB + SHA-256) ----------
export async function saveArtifact(
  companyId: string,
  projectId: string,
  input: {
    id?: string;
    title: string;
    artifactType: FsArtifact['artifactType'];
    path?: string;
    content?: string;
    version?: number;
    createdByName?: string;
  },
): Promise<FsArtifact> {
  const ownerId = uid();
  const raw = input.content ?? '';
  const sizeBytes = new TextEncoder().encode(raw).length;
  if (sizeBytes > LIMITS.ARTIFACT_MAX_BYTES) {
    throw new Error(`Artifact exceeds Firestore 950 KB limit (${sizeBytes} bytes). Store metadata and export via ZIP.`);
  }
  const id = input.id ? clampStr(input.id, LIMITS.ID_MAX) : makeDocId('art');
  const fsPath = `companies/${companyId}/projects/${projectId}/artifacts/${id}`;
  const hash = await sha256Hex(raw);
  try {
    await setDoc(doc(db, fsPath), {
      id,
      companyId,
      projectId,
      ownerId,
      title: clampStr(input.title, LIMITS.ARTIFACT_TITLE_MAX),
      artifactType: input.artifactType,
      path: clampStr(input.path, LIMITS.ARTIFACT_PATH_MAX),
      contentPreview: clampStr(raw, LIMITS.ARTIFACT_PREVIEW_MAX),
      sha256: hash,
      sizeBytes,
      version: Math.max(1, input.version ?? 1),
      createdByName: clampStr(input.createdByName || 'AutoCompany', LIMITS.DISPLAY_NAME_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, fsPath));
    return snap.data() as FsArtifact;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, fsPath);
  }
}

// ---------- Append-Only Logs & Tests ----------
export async function appendExecutionLog(
  companyId: string,
  projectId: string,
  input: { stage?: string; actorName?: string; level: FsExecutionLog['level']; message: string; durationMs?: number },
): Promise<void> {
  const ownerId = uid();
  const id = makeDocId('log');
  const path = `companies/${companyId}/projects/${projectId}/execution_logs/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      projectId,
      ownerId,
      stage: clampStr(input.stage, LIMITS.STAGE_MAX),
      actorName: clampStr(input.actorName, LIMITS.DISPLAY_NAME_MAX),
      level: input.level,
      message: clampStr(input.message, LIMITS.LOG_MSG_MAX),
      ...(input.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(input.durationMs)) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function appendTestResult(
  companyId: string,
  projectId: string,
  input: {
    suiteName: string;
    runType: FsTestResult['runType'];
    status: FsTestResult['status'];
    passedCount: number;
    failedCount: number;
    output?: string;
  },
): Promise<void> {
  const ownerId = uid();
  const id = makeDocId('tst');
  const path = `companies/${companyId}/projects/${projectId}/test_results/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      projectId,
      ownerId,
      suiteName: clampStr(input.suiteName, LIMITS.TEST_SUITE_MAX),
      runType: input.runType,
      status: input.status,
      passedCount: Math.max(0, Math.round(input.passedCount)),
      failedCount: Math.max(0, Math.round(input.failedCount)),
      output: clampStr(input.output, LIMITS.TEST_OUTPUT_MAX),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Messages ----------
export async function sendMessage(
  companyId: string,
  input: {
    channel?: string;
    senderName: string;
    receiverLabel: string;
    messageType: FsMessage['messageType'];
    priority?: FsMessage['priority'];
    content: string;
    relatedMeetingId?: string;
  },
): Promise<void> {
  const ownerId = uid();
  const id = makeDocId('msg');
  const path = `companies/${companyId}/messages/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId,
      channel: clampStr(input.channel || 'general', LIMITS.MSG_CHANNEL_MAX),
      senderName: clampStr(input.senderName, LIMITS.DISPLAY_NAME_MAX),
      receiverLabel: clampStr(input.receiverLabel, LIMITS.DISPLAY_NAME_MAX),
      messageType: input.messageType,
      priority: input.priority || 'medium',
      content: clampStr(input.content, LIMITS.MSG_CONTENT_MAX),
      ...(input.relatedMeetingId ? { relatedMeetingId: clampStr(input.relatedMeetingId, LIMITS.ID_MAX) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeMessages(
  companyId: string,
  onChange: (items: FsMessage[]) => void,
  maxItems = 50,
): Unsubscribe {
  const path = `companies/${companyId}/messages`;
  return onSnapshot(
    query(collection(db, path), orderBy('createdAt', 'desc'), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsMessage)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Meetings & Decisions ----------
export async function createMeeting(
  companyId: string,
  input: { title: string; meetingType: FsMeeting['meetingType']; topic?: string; agenda?: string[] },
): Promise<FsMeeting> {
  const ownerId = uid();
  const id = makeDocId('mtg');
  const path = `companies/${companyId}/meetings/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId,
      title: clampStr(input.title, LIMITS.MEETING_TITLE_MAX),
      meetingType: input.meetingType,
      topic: clampStr(input.topic, LIMITS.MEETING_TOPIC_MAX),
      status: 'scheduled',
      agenda: clampStringArray(input.agenda, LIMITS.MEETING_AGENDA_MAX, LIMITS.MEETING_AGENDA_ITEM_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsMeeting;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function recordDecision(
  companyId: string,
  input: { title: string; rationale?: string; decidedByName: string; category?: string; impact?: FsDecision['impact'] },
): Promise<void> {
  const actorUid = uid();
  const id = makeDocId('dec');
  const path = `companies/${companyId}/decisions/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId: actorUid,
      title: clampStr(input.title, LIMITS.DECISION_TITLE_MAX),
      rationale: clampStr(input.rationale, LIMITS.DECISION_RATIONALE_MAX),
      decidedByName: clampStr(input.decidedByName, LIMITS.DISPLAY_NAME_MAX),
      decidedByUid: actorUid,
      category: clampStr(input.category || 'general', LIMITS.MSG_CHANNEL_MAX),
      impact: input.impact || 'medium',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ---------- Approvals (no self-approval + terminal locking) ----------
export async function requestApproval(
  companyId: string,
  input: {
    requestedByType: 'agent' | 'member';
    requestedByName: string;
    category: string;
    actionKey?: string;
    title: string;
    description?: string;
    estimatedAmount?: number;
  },
): Promise<FsApproval> {
  const actorUid = uid();
  const id = makeDocId('apr');
  const path = `companies/${companyId}/approvals/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId: actorUid,
      requestedByType: input.requestedByType,
      ...(input.requestedByType === 'member' ? { requestedByUid: actorUid } : {}),
      requestedByName: clampStr(input.requestedByName, LIMITS.DISPLAY_NAME_MAX),
      category: clampStr(input.category, LIMITS.MSG_CHANNEL_MAX),
      ...(input.actionKey ? { actionKey: clampStr(input.actionKey, LIMITS.STAGE_MAX) } : {}),
      title: clampStr(input.title, LIMITS.APPROVAL_TITLE_MAX),
      description: clampStr(input.description, LIMITS.APPROVAL_DESC_MAX),
      ...(input.estimatedAmount !== undefined ? { estimatedAmount: Math.max(0, input.estimatedAmount) } : {}),
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, path));
    return snap.data() as FsApproval;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function decideApprovalTransaction(
  companyId: string,
  approvalId: string,
  status: 'approved' | 'rejected',
  decisionNotes?: string,
): Promise<void> {
  const deciderUid = uid();
  const path = `companies/${companyId}/approvals/${approvalId}`;
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, path);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Approval request not found.');
      const approval = snap.data() as FsApproval;
      if (approval.status !== 'pending') {
        throw new Error(`Approval is already finalized (${approval.status}).`);
      }
      if (approval.requestedByType === 'member' && approval.requestedByUid === deciderUid) {
        throw new Error('Self-approval is blocked by governance policy.');
      }
      tx.update(ref, {
        status,
        decidedByUid: deciderUid,
        decisionNotes: clampStr(decisionNotes, LIMITS.APPROVAL_NOTES_MAX),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeApprovals(
  companyId: string,
  onChange: (items: FsApproval[]) => void,
  maxItems = 50,
): Unsubscribe {
  const path = `companies/${companyId}/approvals`;
  return onSnapshot(
    query(collection(db, path), orderBy('createdAt', 'desc'), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsApproval)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

// ---------- Company Memory (structured tagged queries — NOT vector search) ----------
export async function saveCompanyMemory(
  companyId: string,
  input: {
    memoryType: FsCompanyMemory['memoryType'];
    title: string;
    content: string;
    tags?: string[];
    authorName?: string;
  },
): Promise<void> {
  const ownerId = uid();
  const id = makeDocId('mem');
  const path = `companies/${companyId}/company_memory/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId,
      memoryType: input.memoryType,
      title: clampStr(input.title, LIMITS.MEMORY_TITLE_MAX),
      content: clampStr(input.content, LIMITS.MEMORY_CONTENT_MAX),
      tags: clampStringArray(input.tags, LIMITS.MEMORY_TAGS_MAX, LIMITS.MEMORY_TAG_LEN_MAX),
      authorName: clampStr(input.authorName || 'AutoCompany', LIMITS.DISPLAY_NAME_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function queryMemoryByTag(
  companyId: string,
  tag: string,
  maxItems = 25,
): Promise<FsCompanyMemory[]> {
  const path = `companies/${companyId}/company_memory`;
  try {
    const snap = await getDocs(
      query(collection(db, path), where('tags', 'array-contains', tag.trim().toLowerCase()), limit(maxItems)),
    );
    return snap.docs.map((d) => d.data() as FsCompanyMemory);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// ---------- Notifications ----------
export function subscribeNotifications(
  companyId: string,
  recipientUid: string,
  onChange: (items: FsNotification[]) => void,
  maxItems = 25,
): Unsubscribe {
  const path = `companies/${companyId}/notifications`;
  return onSnapshot(
    query(collection(db, path), where('recipientUid', '==', recipientUid), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsNotification)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}

export async function markNotificationRead(companyId: string, notificationId: string): Promise<void> {
  const path = `companies/${companyId}/notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, path), { read: true, updatedAt: serverTimestamp() });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------- Usage & Immutable Audit Logs ----------
export async function recordUsage(
  companyId: string,
  input: {
    category: FsUsageRecord['category'];
    model?: string;
    operation: string;
    inputChars?: number;
    outputChars?: number;
    status: FsUsageRecord['status'];
  },
): Promise<void> {
  const ownerId = uid();
  const id = makeDocId('use');
  const path = `companies/${companyId}/usage/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId,
      category: input.category,
      ...(input.model ? { model: clampStr(input.model, LIMITS.STAGE_MAX) } : {}),
      operation: clampStr(input.operation, LIMITS.STAGE_MAX),
      ...(input.inputChars !== undefined ? { inputChars: Math.max(0, Math.round(input.inputChars)) } : {}),
      ...(input.outputChars !== undefined ? { outputChars: Math.max(0, Math.round(input.outputChars)) } : {}),
      status: input.status,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function appendAuditLog(
  companyId: string,
  input: {
    actorName: string;
    actorType: FsAuditLog['actorType'];
    action: string;
    entityType: string;
    entityId?: string;
    details?: string;
    level?: FsAuditLog['level'];
  },
): Promise<void> {
  const actorUid = uid();
  const id = makeDocId('aud');
  const path = `companies/${companyId}/audit_logs/${id}`;
  try {
    await setDoc(doc(db, path), {
      id,
      companyId,
      ownerId: actorUid,
      actorUid,
      actorName: clampStr(input.actorName, LIMITS.DISPLAY_NAME_MAX),
      actorType: input.actorType,
      action: clampStr(input.action, LIMITS.AUDIT_ACTION_MAX),
      entityType: clampStr(input.entityType, 80),
      ...(input.entityId ? { entityId: clampStr(input.entityId, LIMITS.ID_MAX) } : {}),
      details: clampStr(input.details, LIMITS.AUDIT_DETAILS_MAX),
      level: input.level || 'info',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeAuditLogs(
  companyId: string,
  onChange: (items: FsAuditLog[]) => void,
  maxItems = 40,
): Unsubscribe {
  const path = `companies/${companyId}/audit_logs`;
  return onSnapshot(
    query(collection(db, path), orderBy('createdAt', 'desc'), limit(maxItems)),
    (snap) => onChange(snap.docs.map((d) => d.data() as FsAuditLog)),
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
}
