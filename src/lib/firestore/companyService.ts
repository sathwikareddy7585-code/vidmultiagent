import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import { buildAgentSystemPrompt, CEO_BLUEPRINT, DEPARTMENT_BLUEPRINTS } from '../../server/blueprints.ts';
import {
  clampStr,
  clampStringArray,
  LIMITS,
  sanitizeCode,
  sanitizeId,
  sanitizeSlug,
} from './constants.ts';
import type { FsCompany } from './types.ts';

function requireUid(): { uid: string; displayName: string } {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  return {
    uid: user.uid,
    displayName: clampStr(user.displayName || user.email?.split('@')[0] || 'Founder', LIMITS.DISPLAY_NAME_MAX),
  };
}

export async function getCompany(companyId: string): Promise<FsCompany | null> {
  const path = `companies/${companyId}`;
  try {
    const snap = await getDoc(doc(db, 'companies', companyId));
    return snap.exists() ? (snap.data() as FsCompany) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listOwnedCompanies(maxItems: number = LIMITS.LIST_QUERY_DEFAULT_LIMIT): Promise<FsCompany[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'companies';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(maxItems));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as FsCompany);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeOwnedCompanies(
  uid: string,
  onChange: (companies: FsCompany[]) => void,
  maxItems = 25,
): Unsubscribe {
  const path = 'companies';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(maxItems));
  return onSnapshot(
    q,
    (snap) => {
      onChange(snap.docs.map((d) => d.data() as FsCompany));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, path),
  );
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

export async function createOrSyncCompanyOrganization(input: CreateCompanyInput): Promise<FsCompany> {
  const { uid, displayName } = requireUid();
  if (!auth.currentUser?.emailVerified) {
    throw new Error('Please verify your email address before creating a company in Cloud Firestore.');
  }
  const companyName = clampStr(input.name, LIMITS.COMPANY_NAME_MAX);
  const industry = clampStr(input.industry, LIMITS.INDUSTRY_MAX);
  if (companyName.length < 2) {
    throw new Error('Company name must be at least 2 characters.');
  }
  if (industry.length < 2) {
    throw new Error('Industry must be at least 2 characters.');
  }

  // Deterministic idempotency ID prevents duplicate companies on retries/double-submits
  const nameSlug = sanitizeSlug(companyName).slice(0, 32) || 'company';
  const uidPrefix = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase() || 'usr';
  const companyId = input.id ? sanitizeId(input.id, 'co') : sanitizeId(`co_${uidPrefix}_${nameSlug}`, 'co');

  const existing = await getDoc(doc(db, 'companies', companyId)).catch((error) => {
    const msg = error instanceof Error ? error.message : '';
    if (msg.toLowerCase().includes('permission')) return null;
    handleFirestoreError(error, OperationType.GET, `companies/${companyId}`);
  });

  const companyRef = doc(db, 'companies', companyId);
  const memberRef = doc(db, 'companies', companyId, 'members', uid);
  const companyPayload: Record<string, unknown> = {
    id: companyId,
    ownerId: uid,
    name: companyName,
    industry,
    description: clampStr(input.description, LIMITS.DESCRIPTION_MAX),
    objectives: clampStr(input.objectives, LIMITS.DESCRIPTION_MAX),
    initialIdea: clampStr(input.initialIdea, LIMITS.INITIAL_IDEA_MAX),
    companySize: clampStr(input.companySize || 'Startup (15-40 Agents)', LIMITS.COMPANY_SIZE_MAX),
    operationalPreferences: clampStr(
      input.operationalPreferences || 'Balanced Governance (Founder approves budgets & outreach)',
      LIMITS.OPS_PREFS_MAX,
    ),
    goals: clampStr(input.goals, LIMITS.GOALS_MAX),
    targetCustomers: clampStr(input.targetCustomers, LIMITS.CUSTOMERS_MAX),
    workflowStatus: input.workflowStatus === 'paused' ? 'paused' : 'active',
    ceoStrategicPlan: clampStr(input.ceoStrategicPlan, LIMITS.CEO_PLAN_MAX),
    initialized: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (existing && existing.exists()) {
    const data = existing.data() as FsCompany;
    if (data.initialized) {
      return data;
    }
    // Partial initialization recovery: root company + membership already exist, proceed to batch2
  } else {
    // Batch 1: Atomically create root company + founder membership (satisfies existsAfter/getAfter in rules)
    const batch1 = writeBatch(db);
    const memberPayload = {
      userId: uid,
      companyId,
      displayName,
      role: 'founder',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch1.set(companyRef, companyPayload);
    batch1.set(memberRef, memberPayload);

    try {
      await batch1.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `companies/${companyId}`);
    }
  }

  // Batch 2: Provision CEO, 11 departments, executives/heads, team leads, specialized employees, initial project, memory, kickoff message, decision, notification, audit log
  const batch2 = writeBatch(db);
  const ceoId = sanitizeId(`${companyId}_ceo`, 'agent');

  batch2.set(doc(db, 'companies', companyId, 'agents', ceoId), {
    id: ceoId,
    companyId,
    ownerId: uid,
    employeeCode: sanitizeCode(CEO_BLUEPRINT.code),
    name: clampStr(CEO_BLUEPRINT.name, LIMITS.DISPLAY_NAME_MAX),
    designation: clampStr(CEO_BLUEPRINT.designation, LIMITS.DISPLAY_NAME_MAX),
    tier: 'ceo',
    responsibilities: clampStr(CEO_BLUEPRINT.responsibilities, LIMITS.AGENT_RESPS_MAX),
    skills: clampStringArray(CEO_BLUEPRINT.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
    systemPrompt: clampStr(
      buildAgentSystemPrompt({
        companyName: String(companyPayload.name),
        industry: String(companyPayload.industry),
        designation: CEO_BLUEPRINT.designation,
        departmentName: 'Executive Office',
        responsibilities: CEO_BLUEPRINT.responsibilities,
        tier: 'ceo',
      }),
      LIMITS.AGENT_PROMPT_MAX,
    ),
    status: 'active',
    currentTaskSummary: 'Ready for founder directive',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  let empSeq = 1;
  for (const deptBp of DEPARTMENT_BLUEPRINTS) {
    const deptId = sanitizeId(`${companyId}_dept_${deptBp.slug}`, 'dept');
    const headId = sanitizeId(`${companyId}_head_${deptBp.code.toLowerCase()}`, 'agent');
    const leadId = sanitizeId(`${companyId}_lead_${deptBp.code.toLowerCase()}`, 'agent');
    const deptCode = sanitizeCode(deptBp.code);

    batch2.set(doc(db, 'companies', companyId, 'departments', deptId), {
      id: deptId,
      companyId,
      ownerId: uid,
      name: clampStr(deptBp.name, LIMITS.DEPT_NAME_MAX),
      slug: sanitizeSlug(deptBp.slug),
      code: deptCode,
      description: clampStr(deptBp.description, LIMITS.DEPT_DESC_MAX),
      objectives: clampStr(deptBp.objectives, LIMITS.DEPT_DESC_MAX),
      headAgentId: headId,
      teamLeadAgentId: leadId,
      budgetAllocated: Number(deptBp.budgetAllocated) || 0,
      kpiSummary: 'Initialized in Firestore — awaiting first directive',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch2.set(doc(db, 'companies', companyId, 'agents', headId), {
      id: headId,
      companyId,
      ownerId: uid,
      departmentId: deptId,
      employeeCode: sanitizeCode(`${deptCode}_HEAD`),
      name: clampStr(deptBp.headName, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(deptBp.headTitle, LIMITS.DISPLAY_NAME_MAX),
      tier: deptBp.headTier,
      managerAgentId: ceoId,
      responsibilities: clampStr(deptBp.objectives, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(deptBp.headSkills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      systemPrompt: clampStr(
        buildAgentSystemPrompt({
          companyName: String(companyPayload.name),
          industry: String(companyPayload.industry),
          designation: deptBp.headTitle,
          departmentName: deptBp.name,
          responsibilities: deptBp.objectives,
          tier: deptBp.headTier,
        }),
        LIMITS.AGENT_PROMPT_MAX,
      ),
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch2.set(doc(db, 'companies', companyId, 'agents', leadId), {
      id: leadId,
      companyId,
      ownerId: uid,
      departmentId: deptId,
      employeeCode: sanitizeCode(`${deptCode}_LEAD`),
      name: clampStr(deptBp.leadName, LIMITS.DISPLAY_NAME_MAX),
      designation: clampStr(deptBp.leadTitle, LIMITS.DISPLAY_NAME_MAX),
      tier: 'lead',
      managerAgentId: headId,
      responsibilities: clampStr(`Lead execution and review deliverables for ${deptBp.name}.`, LIMITS.AGENT_RESPS_MAX),
      skills: clampStringArray(deptBp.leadSkills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
      systemPrompt: clampStr(
        buildAgentSystemPrompt({
          companyName: String(companyPayload.name),
          industry: String(companyPayload.industry),
          designation: deptBp.leadTitle,
          departmentName: deptBp.name,
          responsibilities: `Coordinate team execution and review outputs for ${deptBp.name}.`,
          tier: 'lead',
        }),
        LIMITS.AGENT_PROMPT_MAX,
      ),
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const emp of deptBp.employees) {
      const empId = sanitizeId(`${companyId}_emp_${deptBp.code.toLowerCase()}_${empSeq}`, 'agent');
      const empCode = sanitizeCode(`${deptCode}_E${String(empSeq).padStart(2, '0')}`);
      empSeq += 1;

      batch2.set(doc(db, 'companies', companyId, 'agents', empId), {
        id: empId,
        companyId,
        ownerId: uid,
        departmentId: deptId,
        employeeCode: empCode,
        name: clampStr(emp.name, LIMITS.DISPLAY_NAME_MAX),
        designation: clampStr(emp.designation, LIMITS.DISPLAY_NAME_MAX),
        tier: 'employee',
        managerAgentId: leadId,
        responsibilities: clampStr(emp.responsibilities, LIMITS.AGENT_RESPS_MAX),
        skills: clampStringArray(emp.skills, LIMITS.AGENT_SKILLS_MAX, LIMITS.AGENT_SKILL_LEN_MAX),
        systemPrompt: clampStr(
          buildAgentSystemPrompt({
            companyName: String(companyPayload.name),
            industry: String(companyPayload.industry),
            designation: emp.designation,
            departmentName: deptBp.name,
            responsibilities: emp.responsibilities,
            tier: 'employee',
          }),
          LIMITS.AGENT_PROMPT_MAX,
        ),
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  const msgId = sanitizeId(`${companyId}_init_msg`, 'msg');
  batch2.set(doc(db, 'companies', companyId, 'messages', msgId), {
    id: msgId,
    companyId,
    ownerId: uid,
    channel: 'executive',
    senderName: CEO_BLUEPRINT.name,
    receiverLabel: 'All Departments',
    messageType: 'announcement',
    priority: 'high',
    content: clampStr(
      `${String(companyPayload.name)} is initialized in Firestore with ${DEPARTMENT_BLUEPRINTS.length} departments, executives, team leads, and specialist agents. All consequential actions require founder approval.`,
      LIMITS.MSG_CONTENT_MAX,
    ),
    createdAt: serverTimestamp(),
  });

  const memId = sanitizeId(`${companyId}_init_mem`, 'mem');
  batch2.set(doc(db, 'companies', companyId, 'company_memory', memId), {
    id: memId,
    companyId,
    ownerId: uid,
    memoryType: 'policy',
    title: 'Founder Governance Charter',
    content: clampStr(
      `Governance policy: ${String(companyPayload.operationalPreferences)}. Founder approval is mandatory for spending, external outreach, and strategic pivots.`,
      LIMITS.MEMORY_CONTENT_MAX,
    ),
    tags: ['governance', 'charter', 'founder'],
    authorName: CEO_BLUEPRINT.name,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const decId = sanitizeId(`${companyId}_init_dec`, 'dec');
  batch2.set(doc(db, 'companies', companyId, 'decisions', decId), {
    id: decId,
    companyId,
    ownerId: uid,
    title: 'Initialize Autonomous Organization in Firestore',
    rationale: `Provisioned CEO, ${DEPARTMENT_BLUEPRINTS.length} departments, and full reporting hierarchy under Spark-tier Cloud Firestore persistence.`,
    decidedByName: displayName,
    decidedByUid: uid,
    category: 'governance',
    impact: 'high',
    createdAt: serverTimestamp(),
  });

  const notifId = sanitizeId(`${companyId}_init_notif`, 'notif');
  batch2.set(doc(db, 'companies', companyId, 'notifications', notifId), {
    id: notifId,
    companyId,
    ownerId: uid,
    recipientUid: uid,
    title: `${String(companyPayload.name)} connected to Firestore`,
    message: `Initialized ${DEPARTMENT_BLUEPRINTS.length} departments and reporting lines cleanly.`,
    severity: 'success',
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const auditId = sanitizeId(`${companyId}_init_aud`, 'aud');
  batch2.set(doc(db, 'companies', companyId, 'audit_logs', auditId), {
    id: auditId,
    companyId,
    ownerId: uid,
    actorUid: uid,
    actorName: displayName,
    actorType: 'founder',
    action: 'company.firestore_initialized',
    entityType: 'company',
    entityId: companyId,
    details: clampStr(`Initialized ${DEPARTMENT_BLUEPRINTS.length} departments in Firestore.`, LIMITS.AUDIT_DETAILS_MAX),
    level: 'info',
    createdAt: serverTimestamp(),
  });

  // Initial product project derived from Founder's initial idea (idempotent ID)
  const initialProjectId = sanitizeId(`${companyId}_prj_mvp`, 'prj');
  batch2.set(doc(db, 'companies', companyId, 'projects', initialProjectId), {
    id: initialProjectId,
    companyId,
    ownerId: uid,
    name: clampStr(`${companyName} — Initial Product MVP`, LIMITS.PROJECT_NAME_MAX),
    description: clampStr(input.initialIdea || input.description || 'Initial autonomous product initiative.', LIMITS.PROJECT_DESC_MAX),
    techStack: 'React + TypeScript + Firebase Auth + Cloud Firestore',
    status: 'planned',
    priority: 'high',
    progress: 0,
    currentStage: 'initialized',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch2.update(companyRef, {
    initialized: true,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch2.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companies/${companyId}/*`);
  }

  const saved = await getCompany(companyId);
  if (!saved || !saved.initialized) {
    throw new Error('Company initialization could not be verified in Cloud Firestore. Please retry setup.');
  }
  return saved;
}

export async function setCompanyWorkflowStatus(
  companyId: string,
  workflowStatus: 'active' | 'paused',
): Promise<void> {
  const path = `companies/${companyId}`;
  try {
    await updateDoc(doc(db, 'companies', companyId), {
      workflowStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCompanyProfile(
  companyId: string,
  patch: Partial<
    Pick<
      FsCompany,
      'name' | 'industry' | 'description' | 'objectives' | 'initialIdea' | 'goals' | 'targetCustomers' | 'ceoStrategicPlan'
    >
  >,
): Promise<void> {
  const path = `companies/${companyId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.name !== undefined) clean.name = clampStr(patch.name, LIMITS.COMPANY_NAME_MAX);
  if (patch.industry !== undefined) clean.industry = clampStr(patch.industry, LIMITS.INDUSTRY_MAX);
  if (patch.description !== undefined) clean.description = clampStr(patch.description, LIMITS.DESCRIPTION_MAX);
  if (patch.objectives !== undefined) clean.objectives = clampStr(patch.objectives, LIMITS.DESCRIPTION_MAX);
  if (patch.initialIdea !== undefined) clean.initialIdea = clampStr(patch.initialIdea, LIMITS.INITIAL_IDEA_MAX);
  if (patch.goals !== undefined) clean.goals = clampStr(patch.goals, LIMITS.GOALS_MAX);
  if (patch.targetCustomers !== undefined) clean.targetCustomers = clampStr(patch.targetCustomers, LIMITS.CUSTOMERS_MAX);
  if (patch.ceoStrategicPlan !== undefined) clean.ceoStrategicPlan = clampStr(patch.ceoStrategicPlan, LIMITS.CEO_PLAN_MAX);

  try {
    await updateDoc(doc(db, 'companies', companyId), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
