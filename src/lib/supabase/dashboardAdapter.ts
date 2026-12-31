import type { Company } from '../../types.ts';
import type { SbCompany } from './types.ts';

/**
 * Deterministic positive integer hash so Supabase string IDs remain compatible
 * with existing dashboard views that store numeric activeCompanyId keys.
 */
export function stableNumericId(strId: string): number {
  let hash = 5381;
  for (let i = 0; i < strId.length; i += 1) {
    hash = ((hash << 5) + hash + strId.charCodeAt(i)) | 0;
  }
  const positive = Math.abs(hash) % 2_000_000_000;
  return positive === 0 ? 1 : positive;
}

export function mapSbCompanyToCompany(sbCompany: SbCompany): Company & { supabaseId: string } {
  return {
    id: stableNumericId(sbCompany.id),
    supabaseId: sbCompany.id,
    ownerId: 0,
    name: sbCompany.name,
    industry: sbCompany.industry,
    description: sbCompany.description || '',
    objectives: sbCompany.objectives || '',
    initialIdea: sbCompany.initialIdea || '',
    companySize: sbCompany.companySize || 'Startup (15-40 Agents)',
    operationalPreferences: sbCompany.operationalPreferences || '',
    goals: sbCompany.goals || '',
    targetCustomers: sbCompany.targetCustomers || '',
    workflowStatus: sbCompany.workflowStatus || 'active',
    ceoStrategicPlan: sbCompany.ceoStrategicPlan || null,
    ceoAnnouncements: [],
    isDemoSeeded: false,
    ceoActivatedAt: sbCompany.initialized ? sbCompany.updatedAt || sbCompany.createdAt || null : null,
    createdAt: sbCompany.createdAt || new Date().toISOString(),
  };
}
