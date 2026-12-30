import { count, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devProjects, devWorkflowSteps } from '../db/schema.ts';

/**
 * Local-First Background Processing Queue Status
 *
 * Uses the existing database (PostgreSQL in production / Cloud SQL, or SQLite in standalone local mode)
 * to persist workflow jobs and step states so interrupted jobs recover cleanly on restart.
 * Redis/Celery is strictly optional and never required to start AutoCompany.
 */

export interface BackgroundQueueStatus {
  mode: 'local_db_queue' | 'redis_optional';
  redisConfigured: boolean;
  redisRequired: false;
  recoverableAfterRestart: boolean;
  activeProjects: number;
  queuedSteps: number;
  runningSteps: number;
  failedSteps: number;
  note: string;
}

export async function getBackgroundQueueStatus(): Promise<BackgroundQueueStatus> {
  const redisUrl = (process.env['REDIS_URL'] ?? '').trim();
  const [activeRow] = await db
    .select({ value: count() })
    .from(devProjects)
    .where(eq(devProjects.status, 'running'));
  const [pendingRow] = await db
    .select({ value: count() })
    .from(devWorkflowSteps)
    .where(eq(devWorkflowSteps.status, 'pending'));
  const [runningRow] = await db
    .select({ value: count() })
    .from(devWorkflowSteps)
    .where(eq(devWorkflowSteps.status, 'running'));
  const [failedRow] = await db
    .select({ value: count() })
    .from(devWorkflowSteps)
    .where(eq(devWorkflowSteps.status, 'failed'));

  return {
    mode: redisUrl ? 'redis_optional' : 'local_db_queue',
    redisConfigured: Boolean(redisUrl),
    redisRequired: false,
    recoverableAfterRestart: true,
    activeProjects: Number(activeRow?.value ?? 0),
    queuedSteps: Number(pendingRow?.value ?? 0),
    runningSteps: Number(runningRow?.value ?? 0),
    failedSteps: Number(failedRow?.value ?? 0),
    note: redisUrl
      ? 'Optional REDIS_URL is configured for production scaling; local persistent DB queue remains active for workflow durability.'
      : 'Running persistent database-backed local task queue with automatic restart recovery. Redis/Celery is optional and not required.',
  };
}
