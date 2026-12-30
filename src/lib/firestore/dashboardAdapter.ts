import type { Company } from '../../types.ts';
import type { FsCompany } from './types.ts';

function toIsoDate(ts: unknown): string {
  if (ts && typeof ts === 'object' && 'toDate' in ts && typeof (ts as { toDate?: unknown }).toDate === 'function') {
    try {
      return (ts as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof ts === 'string' && ts.trim()) return ts;
  return new Date().toISOString();
}

/**
 * Produces a stable positive integer view ID from a Firestore string ID
 * so existing UI selectors expecting numeric Company.id continue working cleanly.
 */
export function stableNumericId(strId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < strId.length; i += 1) {
    hash ^= strId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) || 1;
}

export function mapFsCompanyToCompany(fsCompany: FsCompany): Company & { firestoreId: string } {
  return {
    id: stableNumericId(fsCompany.id),
    firestoreId: fsCompany.id,
    ownerId: stableNumericId(fsCompany.ownerId),
    name: fsCompany.name,
    industry: fsCompany.industry,
    description: fsCompany.description || '',
    objectives: fsCompany.objectives || '',
    initialIdea: fsCompany.initialIdea || '',
    companySize: fsCompany.companySize || 'Startup (15-40 Agents)',
    operationalPreferences: fsCompany.operationalPreferences || 'Balanced Governance (Founder approves budgets & outreach)',
    goals: fsCompany.goals || '',
    targetCustomers: fsCompany.targetCustomers || '',
    workflowStatus: fsCompany.workflowStatus || 'active',
    ceoStrategicPlan: fsCompany.ceoStrategicPlan || null,
    ceoAnnouncements: [],
    isDemoSeeded: false,
    ceoActivatedAt: fsCompany.initialized ? toIsoDate(fsCompany.updatedAt) : null,
    createdAt: toIsoDate(fsCompany.createdAt),
  };
}
