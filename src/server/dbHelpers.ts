import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { activityLogs, companies, users } from '../db/schema.ts';

export async function getOrCreateUser(uid: string, email: string, displayName?: string) {
  try {
    const cleanName = displayName?.trim() || email.split('@')[0] || 'Founder';
    const result = await db
      .insert(users)
      .values({ uid, email, displayName: cleanName, role: 'founder' })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName: cleanName },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database request failed. Please try again.', { cause: error });
  }
}

export async function getOwnedCompany(companyId: number, userId: number) {
  try {
    const rows = await db
      .select()
      .from(companies)
      .where(and(eq(companies.id, companyId), eq(companies.ownerId, userId)))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Failed to verify company ownership:', error);
    throw new Error('Database request failed. Please try again.', { cause: error });
  }
}

export async function recordActivity(params: {
  companyId: number;
  actorType: 'founder' | 'agent' | 'system';
  actorName: string;
  action: string;
  entityType: string;
  entityId?: number | null;
  details: string;
  level?: 'info' | 'warning' | 'error';
}) {
  try {
    const [row] = await db
      .insert(activityLogs)
      .values({
        companyId: params.companyId,
        actorType: params.actorType,
        actorName: params.actorName,
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId ?? null,
        details: params.details,
        level: params.level ?? 'info',
      })
      .returning();
    return row;
  } catch (error) {
    console.error('Failed to record activity log:', error);
    return null;
  }
}

export function sanitizeDbError(context: string, error: unknown): Error {
  console.error(`DB error [${context}]:`, error);
  return new Error('A database error occurred while processing your request.', { cause: error });
}
