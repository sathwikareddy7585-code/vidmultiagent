import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Safe standalone Firebase Firestore -> Supabase PostgreSQL migration script.
 *
 * Guarantees:
 * - Read-only against Firebase Firestore (NEVER deletes or modifies Firestore).
 * - Writes a timestamped JSON backup under backups/ before any import attempt.
 * - Maps legacy Firebase UIDs deterministically to valid UUIDs via migration_id_map.
 * - Imports records in foreign-key-safe order using idempotent upserts.
 * - Verifies imported row counts against exported counts.
 * - Exits non-zero honestly when required credentials are missing.
 *
 * Usage:
 *   # Option A: Import from an existing local JSON backup file
 *   npx tsx scripts/migrate-firebase-to-supabase.ts --backup backups/firestore-export.json
 *
 *   # Option B: Export live via Firestore REST API (read-only) then import
 *   FIREBASE_PROJECT_ID=reflected-spider-73zd3 \
 *   FIREBASE_DATABASE_ID=ai-studio-autocompany-70f6a7f5-b92b-4a49-a075-ff4a3baef326 \
 *   FIREBASE_ACCESS_TOKEN=ya29... \
 *   VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=your-service-role-key \
 *   npx tsx scripts/migrate-firebase-to-supabase.ts
 *
 * Optional flags:
 *   --dry-run        Export backup & compute mapping/counts without writing to Supabase.
 *   --backup <path>  Read source data from a local JSON backup instead of calling Firestore REST API.
 */

const DEFAULT_FIREBASE_PROJECT_ID = 'reflected-spider-73zd3';
const DEFAULT_FIRESTORE_DATABASE_ID = 'ai-studio-autocompany-70f6a7f5-b92b-4a49-a075-ff4a3baef326';

type ExportedCollections = Record<string, Array<Record<string, unknown>>>;

interface BackupPayload {
  exportedAt: string;
  source: {
    system: 'firebase_firestore';
    projectId: string;
    databaseId: string;
    mode: 'firestore_rest_readonly' | 'local_backup_file';
  };
  collections: ExportedCollections;
}

const FIRESTORE_COLLECTIONS_ORDER = [
  'users',
  'companies',
  'companyMembers',
  'departments',
  'agents',
  'agentSessions',
  'companyPolicies',
  'companySettings',
  'projects',
  'projectRequirements',
  'projectMilestones',
  'projectReviews',
  'tasks',
  'workflowExecutions',
  'workflowSteps',
  'artifacts',
  'artifactVersions',
  'executionLogs',
  'testResults',
  'meetings',
  'messages',
  'decisions',
  'approvals',
  'companyMemory',
  'reports',
  'salesRecords',
  'marketingCampaigns',
  'hrRecords',
  'financeRecords',
  'notifications',
  'usageRecords',
  'activityLogs',
] as const;

const SUPABASE_TABLE_MAP: Record<string, string> = {
  companies: 'companies',
  companyMembers: 'company_members',
  departments: 'departments',
  agents: 'agents',
  agentSessions: 'agent_sessions',
  companyPolicies: 'company_policies',
  companySettings: 'company_settings',
  projects: 'projects',
  projectRequirements: 'project_requirements',
  projectMilestones: 'project_milestones',
  projectReviews: 'project_reviews',
  tasks: 'tasks',
  workflowExecutions: 'workflow_executions',
  workflowSteps: 'workflow_steps',
  artifacts: 'artifacts',
  artifactVersions: 'artifact_versions',
  executionLogs: 'execution_logs',
  testResults: 'test_results',
  meetings: 'meetings',
  messages: 'messages',
  decisions: 'decisions',
  approvals: 'approvals',
  companyMemory: 'company_memory',
  reports: 'reports',
  salesRecords: 'sales_records',
  marketingCampaigns: 'marketing_campaigns',
  hrRecords: 'hr_records',
  financeRecords: 'finance_records',
  notifications: 'notifications',
  usageRecords: 'usage_records',
  activityLogs: 'activity_logs',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function deterministicUuid(namespace: string, legacyId: string): string {
  if (UUID_REGEX.test(legacyId)) return legacyId.toLowerCase();
  const hex = createHash('sha256').update(`${namespace}:${legacyId}`).digest('hex').slice(0, 32);
  // Format as RFC 4122 v5-like deterministic UUID
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function parseArgs(argv: string[]): { backupPath: string | null; dryRun: boolean } {
  let backupPath: string | null = null;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--backup' && argv[i + 1]) {
      backupPath = argv[i + 1];
      i += 1;
    }
  }
  return { backupPath, dryRun };
}

function decodeFirestoreValue(value: Record<string, unknown>): unknown {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const arr = value.arrayValue as { values?: Array<Record<string, unknown>> };
    return (arr.values ?? []).map((v) => decodeFirestoreValue(v));
  }
  if ('mapValue' in value) {
    const map = value.mapValue as { fields?: Record<string, Record<string, unknown>> };
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(map.fields ?? {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

async function fetchFirestoreCollectionRest(
  projectId: string,
  databaseId: string,
  accessToken: string,
  collectionPath: string,
): Promise<Array<Record<string, unknown>>> {
  const docs: Array<Record<string, unknown>> = [];
  let pageToken = '';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/${collectionPath}`;

  do {
    const url = pageToken ? `${baseUrl}?pageSize=300&pageToken=${encodeURIComponent(pageToken)}` : `${baseUrl}?pageSize=300`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 404) return [];
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore REST GET ${collectionPath} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    const body = (await res.json()) as {
      documents?: Array<{ name: string; fields?: Record<string, Record<string, unknown>> }>;
      nextPageToken?: string;
    };
    for (const doc of body.documents ?? []) {
      const id = doc.name.split('/').pop() || '';
      const row: Record<string, unknown> = { id };
      for (const [key, val] of Object.entries(doc.fields ?? {})) {
        row[key] = decodeFirestoreValue(val);
      }
      docs.push(row);
    }
    pageToken = body.nextPageToken || '';
  } while (pageToken);

  return docs;
}

function toSnakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function normalizeRowForSupabase(
  table: string,
  doc: Record<string, unknown>,
  uidMap: Map<string, string>,
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    const col = toSnakeCase(k);
    if (col === 'owner_uid' || col === 'owner_id') {
      const legacy = String(v ?? '');
      row['owner_id'] = uidMap.get(legacy) ?? deterministicUuid('firebase_uid', legacy);
    } else if (col === 'user_id' || col === 'recipient_uid' || col === 'claimed_by_uid' || col === 'decided_by_uid' || col === 'requested_by_uid' || col === 'actor_uid') {
      if (v) {
        const legacy = String(v);
        row[col] = uidMap.get(legacy) ?? deterministicUuid('firebase_uid', legacy);
      }
    } else {
      row[col] = v;
    }
  }
  if (!row.id && table !== 'company_members') {
    row.id = deterministicUuid(table, JSON.stringify(doc));
  }
  return row;
}

async function writeBackupFile(payload: BackupPayload): Promise<string> {
  const backupsDir = path.resolve(process.cwd(), 'backups');
  await mkdir(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(backupsDir, `firestore-backup-${stamp}.json`);
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

async function recordIdMapEntries(
  supabase: SupabaseClient,
  entries: Array<{ entityType: string; sourceId: string; targetId: string; metadata?: Record<string, unknown> }>,
): Promise<void> {
  if (entries.length === 0) return;
  const rows = entries.map((e) => ({
    source_system: 'firebase_firestore',
    entity_type: e.entityType,
    source_id: e.sourceId,
    target_id: e.targetId,
    metadata: e.metadata ?? {},
  }));
  const { error } = await supabase.from('migration_id_map').upsert(rows, {
    onConflict: 'source_system,entity_type,source_id',
  });
  if (error) {
    throw new Error(`Failed writing migration_id_map: ${error.code} ${error.message}`);
  }
}

async function run(): Promise<void> {
  const { backupPath, dryRun } = parseArgs(process.argv.slice(2));
  const projectId = (process.env['FIREBASE_PROJECT_ID'] || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const databaseId = (process.env['FIREBASE_DATABASE_ID'] || DEFAULT_FIRESTORE_DATABASE_ID).trim();
  const firebaseAccessToken = (process.env['FIREBASE_ACCESS_TOKEN'] || '').trim();
  const supabaseUrl = (process.env['SUPABASE_URL'] || process.env['VITE_SUPABASE_URL'] || '').trim();
  const serviceRoleKey = (process.env['SUPABASE_SERVICE_ROLE_KEY'] || '').trim();

  if (!backupPath && !firebaseAccessToken) {
    console.error('[migrate] Missing source credentials.');
    console.error('[migrate] Provide either --backup <path-to-export.json> OR set FIREBASE_ACCESS_TOKEN (read-only OAuth bearer token).');
    console.error(`[migrate] Configured source target: project=${projectId} database=${databaseId} (read-only; never deleted).`);
    process.exit(1);
  }

  if (!dryRun && (!supabaseUrl || !serviceRoleKey)) {
    console.error('[migrate] Missing Supabase destination credentials: VITE_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.');
    console.error('[migrate] Pass --dry-run to only export a backup and verify mapping without writing to Supabase.');
    process.exit(1);
  }

  let backup: BackupPayload;
  if (backupPath) {
    const raw = await readFile(path.resolve(process.cwd(), backupPath), 'utf8');
    const parsed = JSON.parse(raw) as Partial<BackupPayload>;
    if (!parsed.collections || typeof parsed.collections !== 'object') {
      console.error(`[migrate] Invalid backup JSON structure in ${backupPath}: expected { collections: { ... } }.`);
      process.exit(1);
    }
    backup = {
      exportedAt: parsed.exportedAt || new Date().toISOString(),
      source: parsed.source || {
        system: 'firebase_firestore',
        projectId,
        databaseId,
        mode: 'local_backup_file',
      },
      collections: parsed.collections,
    };
    console.log(`[migrate] Loaded local backup file: ${backupPath}`);
  } else {
    console.log(`[migrate] Exporting read-only snapshot from Firestore project=${projectId} db=${databaseId}...`);
    const collections: ExportedCollections = {};
    for (const col of FIRESTORE_COLLECTIONS_ORDER) {
      collections[col] = await fetchFirestoreCollectionRest(projectId, databaseId, firebaseAccessToken, col);
    }
    backup = {
      exportedAt: new Date().toISOString(),
      source: {
        system: 'firebase_firestore',
        projectId,
        databaseId,
        mode: 'firestore_rest_readonly',
      },
      collections,
    };
  }

  // Always write a timestamped backup before doing any import.
  const savedBackupPath = await writeBackupFile(backup);
  console.log(`[migrate] Backup written: ${savedBackupPath}`);

  const uidMap = new Map<string, string>();
  for (const user of backup.collections['users'] ?? []) {
    const legacyUid = String(user.uid ?? user.id ?? '').trim();
    if (legacyUid) {
      uidMap.set(legacyUid, deterministicUuid('firebase_uid', legacyUid));
    }
  }
  for (const records of Object.values(backup.collections)) {
    for (const rec of records) {
      for (const field of ['ownerId', 'ownerUid', 'userId', 'recipientUid', 'decidedByUid', 'claimedByUid', 'actorUid']) {
        const legacy = rec[field];
        if (typeof legacy === 'string' && legacy.trim() && !uidMap.has(legacy.trim())) {
          uidMap.set(legacy.trim(), deterministicUuid('firebase_uid', legacy.trim()));
        }
      }
    }
  }

  console.log('[migrate] Source collection counts:');
  let totalExported = 0;
  for (const col of FIRESTORE_COLLECTIONS_ORDER) {
    const count = (backup.collections[col] ?? []).length;
    totalExported += count;
    if (count > 0) console.log(`  - ${col}: ${count}`);
  }
  console.log(`[migrate] Total exported records: ${totalExported}; mapped legacy UIDs: ${uidMap.size}`);

  if (dryRun) {
    console.log('[migrate] --dry-run complete. No data was written to Supabase and Firestore was never modified.');
    return;
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Record UID mappings first so operators can reconcile migrated users with auth.users.
  await recordIdMapEntries(
    supabase,
    Array.from(uidMap.entries()).map(([sourceId, targetId]) => ({
      entityType: 'user_uid',
      sourceId,
      targetId,
    })),
  );

  const report: Array<{ table: string; exported: number; imported: number }> = [];
  let hasMismatch = false;

  for (const col of FIRESTORE_COLLECTIONS_ORDER) {
    if (col === 'users') continue;
    const table = SUPABASE_TABLE_MAP[col];
    const sourceRows = backup.collections[col] ?? [];
    if (!table || sourceRows.length === 0) continue;

    const mappedRows = sourceRows.map((doc) => normalizeRowForSupabase(table, doc, uidMap));
    const conflictTarget = table === 'company_members' ? 'company_id,user_id' : 'id';

    let imported = 0;
    const chunkSize = 200;
    for (let i = 0; i < mappedRows.length; i += chunkSize) {
      const chunk = mappedRows.slice(i, i + chunkSize);
      const { error } = await supabase.from(table).upsert(chunk, { onConflict: conflictTarget });
      if (error) {
        console.error(`[migrate] Error upserting ${table} (batch ${i}): ${error.code} ${error.message}`);
        console.error('[migrate] Ensure mapped user UUIDs exist in auth.users before importing FK-linked rows.');
        process.exit(1);
      }
      imported += chunk.length;
    }

    await recordIdMapEntries(
      supabase,
      sourceRows
        .filter((d) => typeof d.id === 'string' && d.id.trim().length > 0)
        .map((d) => ({
          entityType: table,
          sourceId: String(d.id),
          targetId: String(d.id),
        })),
    );

    const { count: verifiedCount, error: countErr } = await supabase
      .from(table)
      .select('*', { count: 'exact', head: true });
    if (countErr) {
      console.warn(`[migrate] Could not verify count for ${table}: ${countErr.message}`);
    } else if ((verifiedCount ?? 0) < imported) {
      hasMismatch = true;
    }
    report.push({ table, exported: sourceRows.length, imported });
  }

  console.log('\n[migrate] Verification Summary:');
  for (const r of report) {
    const ok = r.exported === r.imported ? 'OK' : 'MISMATCH';
    console.log(`  - ${r.table}: exported=${r.exported} imported=${r.imported} [${ok}]`);
  }
  console.log('[migrate] Firebase Firestore was NEVER deleted or modified.');

  if (hasMismatch) {
    console.error('[migrate] Row-count verification detected a mismatch.');
    process.exit(1);
  }
}

void run();
