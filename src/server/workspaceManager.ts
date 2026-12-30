import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devEvents, devFiles, devFileVersions, devProjects } from '../db/schema.ts';
import { broadcastCompanyEvent } from './ws.ts';
import { buildZipBuffer, type ZipEntryInput } from './zipBuilder.ts';

export const WORKSPACE_ROOT = path.resolve(process.cwd(), 'workspace');
const MAX_FILE_BYTES = 512 * 1024; // 512 KB per file safeguard
const MAX_SEARCH_RESULTS = 60;
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', '__pycache__', '.tmp', 'dist']);

function ensureWorkspaceRoot(): void {
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
}

export function getProjectWorkspaceDir(devProjectId: number): string {
  if (!Number.isInteger(devProjectId) || devProjectId <= 0) {
    throw new Error('Invalid project ID');
  }
  ensureWorkspaceRoot();
  const dir = path.resolve(WORKSPACE_ROOT, `project_${devProjectId}`);
  if (!dir.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error('Workspace path escaped root boundary');
  }
  return dir;
}

/**
 * Strictly confines any relative path inside workspace/project_<id>/.
 * Blocks null bytes, absolute paths, traversal segments, and symlink escapes.
 */
export function resolveWorkspacePath(devProjectId: number, relPath: string): {
  absPath: string;
  normalizedRel: string;
  projectDir: string;
} {
  const projectDir = getProjectWorkspaceDir(devProjectId);
  fs.mkdirSync(projectDir, { recursive: true });

  const raw = String(relPath ?? '').replace(/\\/g, '/').trim();
  if (raw.includes('\0')) {
    throw new Error('Invalid path: contains null byte');
  }
  if (path.isAbsolute(raw)) {
    throw new Error('Absolute paths are not allowed inside project workspaces');
  }
  const cleaned = raw === '' || raw === '.' ? '.' : raw.replace(/^\/+/, '');
  const absPath = path.resolve(projectDir, cleaned);

  if (absPath !== projectDir && !absPath.startsWith(projectDir + path.sep)) {
    throw new Error('Path traversal denied: target must stay inside project workspace');
  }

  // Symlink escape guard on nearest existing ancestor
  const realProject = fs.realpathSync(projectDir);
  let probe = absPath;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== realProject && !realProbe.startsWith(realProject + path.sep)) {
      throw new Error('Symlink escape denied: target resolves outside project workspace');
    }
  }

  const normalizedRel = absPath === projectDir ? '.' : path.relative(projectDir, absPath).replace(/\\/g, '/');
  return { absPath, normalizedRel, projectDir };
}

export async function emitDevEvent(params: {
  companyId: number;
  devProjectId: number;
  eventType:
    | 'stage'
    | 'decision'
    | 'tool_call'
    | 'tool_result'
    | 'file_written'
    | 'command'
    | 'test'
    | 'build'
    | 'debug'
    | 'error'
    | 'handover'
    | 'approval'
    | 'preview';
  agentName: string;
  stageKey?: string;
  summary: string;
  payload?: Record<string, unknown>;
}): Promise<number> {
  const [row] = await db
    .insert(devEvents)
    .values({
      companyId: params.companyId,
      devProjectId: params.devProjectId,
      eventType: params.eventType,
      agentName: params.agentName,
      stageKey: params.stageKey ?? '',
      summary: params.summary.slice(0, 600),
      payloadJson: params.payload ?? {},
    })
    .returning();

  broadcastCompanyEvent(params.companyId, 'dev:event', {
    id: row.id,
    devProjectId: params.devProjectId,
    eventType: params.eventType,
    agentName: params.agentName,
    stageKey: params.stageKey ?? '',
    summary: row.summary,
    payload: params.payload ?? {},
  });

  return row.id;
}

export async function initializeProjectWorkspace(devProjectId: number, companyId: number, name: string, idea: string): Promise<string> {
  const projectDir = getProjectWorkspaceDir(devProjectId);
  const dirs = ['frontend', 'backend', 'database', 'tests', 'docs', '.tmp'];
  for (const d of dirs) {
    fs.mkdirSync(path.join(projectDir, d), { recursive: true });
  }

  // Only write baseline README/.env.example if not already present (idempotent on restart)
  const readmePath = path.join(projectDir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    await writeWorkspaceFile({
      devProjectId,
      companyId,
      relPath: 'README.md',
      content: `# ${name}\n\n${idea}\n\n> Workspace created by AutoCompany Autonomous Product Development Engine.\n> Generated files are version-tracked inside \`workspace/project_${devProjectId}/\`.\n`,
      authorAgent: 'system',
      changeSummary: 'Initialize project workspace README',
      emitEvent: false,
    });
  }

  return path.relative(process.cwd(), projectDir).replace(/\\/g, '/');
}

export function createWorkspaceDirectory(devProjectId: number, relPath: string): { created: string } {
  const { absPath, normalizedRel } = resolveWorkspacePath(devProjectId, relPath);
  fs.mkdirSync(absPath, { recursive: true });
  return { created: normalizedRel };
}

export function listWorkspaceFiles(devProjectId: number, subDir = '.', includeHidden = false): Array<{
  relPath: string;
  sizeBytes: number;
  isDir: boolean;
}> {
  const { absPath, projectDir } = resolveWorkspacePath(devProjectId, subDir);
  if (!fs.existsSync(absPath)) {
    return [];
  }

  const out: Array<{ relPath: string; sizeBytes: number; isDir: boolean }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || out.length > 400) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (!includeHidden && entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(projectDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        out.push({ relPath: rel, sizeBytes: 0, isDir: true });
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        out.push({ relPath: rel, sizeBytes: stat.size, isDir: false });
      }
    }
  };

  walk(absPath, 0);
  return out;
}

export function readWorkspaceFile(devProjectId: number, relPath: string, maxChars = 48000): {
  relPath: string;
  content: string;
  sizeBytes: number;
  truncated: boolean;
} {
  const { absPath, normalizedRel } = resolveWorkspacePath(devProjectId, relPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`File not found: ${normalizedRel}`);
  }
  const buf = fs.readFileSync(absPath);
  const text = buf.toString('utf8');
  const truncated = text.length > maxChars;
  return {
    relPath: normalizedRel,
    content: truncated ? text.slice(0, maxChars) : text,
    sizeBytes: buf.length,
    truncated,
  };
}

export async function writeWorkspaceFile(params: {
  devProjectId: number;
  companyId: number;
  relPath: string;
  content: string;
  authorAgent: string;
  changeSummary?: string;
  stageKey?: string;
  emitEvent?: boolean;
}): Promise<{
  relPath: string;
  version: number;
  sizeBytes: number;
  sha256: string;
  isNew: boolean;
}> {
  const { absPath, normalizedRel } = resolveWorkspacePath(params.devProjectId, params.relPath);
  if (normalizedRel === '.' || normalizedRel === '') {
    throw new Error('Cannot write to workspace root directory');
  }
  if (normalizedRel.startsWith('.git/') || normalizedRel === '.git') {
    throw new Error('Direct writes to .git directory are prohibited');
  }

  const contentStr = String(params.content ?? '');
  const buf = Buffer.from(contentStr, 'utf8');
  if (buf.length > MAX_FILE_BYTES) {
    throw new Error(`File exceeds maximum size limit (${MAX_FILE_BYTES} bytes)`);
  }

  const isNew = !fs.existsSync(absPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, buf);

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  // Persist file metadata & immutable version snapshot
  const [existing] = await db
    .select()
    .from(devFiles)
    .where(and(eq(devFiles.devProjectId, params.devProjectId), eq(devFiles.relPath, normalizedRel)))
    .limit(1);

  let fileRow: typeof devFiles.$inferSelect;
  if (existing) {
    const nextVer = existing.version + 1;
    const [updated] = await db
      .update(devFiles)
      .set({
        version: nextVer,
        sizeBytes: buf.length,
        sha256,
        authorAgent: params.authorAgent,
        changeSummary: (params.changeSummary ?? 'Updated file').slice(0, 300),
        updatedAt: new Date(),
      })
      .where(eq(devFiles.id, existing.id))
      .returning();
    fileRow = updated;
  } else {
    const [inserted] = await db
      .insert(devFiles)
      .values({
        devProjectId: params.devProjectId,
        relPath: normalizedRel,
        version: 1,
        sizeBytes: buf.length,
        sha256,
        authorAgent: params.authorAgent,
        changeSummary: (params.changeSummary ?? 'Created file').slice(0, 300),
      })
      .returning();
    fileRow = inserted;
  }

  await db.insert(devFileVersions).values({
    devProjectId: params.devProjectId,
    fileId: fileRow.id,
    relPath: normalizedRel,
    version: fileRow.version,
    content: contentStr,
    sha256,
    authorAgent: params.authorAgent,
    changeSummary: (params.changeSummary ?? (isNew ? 'Created file' : 'Updated file')).slice(0, 300),
  });

  if (params.emitEvent !== false) {
    await emitDevEvent({
      companyId: params.companyId,
      devProjectId: params.devProjectId,
      eventType: 'file_written',
      agentName: params.authorAgent,
      stageKey: params.stageKey,
      summary: `${isNew ? 'Created' : 'Updated'} ${normalizedRel} (v${fileRow.version}, ${buf.length} bytes)`,
      payload: {
        relPath: normalizedRel,
        version: fileRow.version,
        sizeBytes: buf.length,
        isNew,
      },
    });
  }

  return {
    relPath: normalizedRel,
    version: fileRow.version,
    sizeBytes: buf.length,
    sha256,
    isNew,
  };
}

export async function editWorkspaceFile(params: {
  devProjectId: number;
  companyId: number;
  relPath: string;
  targetText: string;
  replacementText: string;
  authorAgent: string;
  changeSummary?: string;
  stageKey?: string;
}): Promise<{ relPath: string; version: number; sizeBytes: number; occurrencesReplaced: number }> {
  const current = readWorkspaceFile(params.devProjectId, params.relPath, MAX_FILE_BYTES);
  if (!params.targetText || !current.content.includes(params.targetText)) {
    throw new Error(`Target snippet not found in ${current.relPath}. Read the file first to copy exact text.`);
  }
  const occurrences = current.content.split(params.targetText).length - 1;
  const updated = current.content.replace(params.targetText, params.replacementText);
  const res = await writeWorkspaceFile({
    devProjectId: params.devProjectId,
    companyId: params.companyId,
    relPath: current.relPath,
    content: updated,
    authorAgent: params.authorAgent,
    changeSummary: params.changeSummary ?? `Edited ${current.relPath}`,
    stageKey: params.stageKey,
  });
  return {
    relPath: res.relPath,
    version: res.version,
    sizeBytes: res.sizeBytes,
    occurrencesReplaced: occurrences > 0 ? 1 : 0,
  };
}

export function searchWorkspaceCode(devProjectId: number, query: string): Array<{
  relPath: string;
  lineNumber: number;
  line: string;
}> {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const lower = q.toLowerCase();
  const files = listWorkspaceFiles(devProjectId, '.', false).filter((f) => !f.isDir);
  const matches: Array<{ relPath: string; lineNumber: number; line: string }> = [];

  for (const f of files) {
    if (matches.length >= MAX_SEARCH_RESULTS) break;
    if (f.sizeBytes > MAX_FILE_BYTES) continue;
    try {
      const { absPath } = resolveWorkspacePath(devProjectId, f.relPath);
      const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(lower)) {
          matches.push({
            relPath: f.relPath,
            lineNumber: i + 1,
            line: lines[i].slice(0, 220),
          });
          if (matches.length >= MAX_SEARCH_RESULTS) break;
        }
      }
    } catch {
      // skip unreadable files
    }
  }
  return matches;
}

export async function inspectWorkspaceProject(devProjectId: number): Promise<{
  project: { id: number; name: string; techStack: string; status: string; workspaceRelPath: string };
  totalFiles: number;
  totalBytes: number;
  directories: string[];
  files: Array<{ relPath: string; sizeBytes: number }>;
  trackedFilesCount: number;
}> {
  const [proj] = await db.select().from(devProjects).where(eq(devProjects.id, devProjectId)).limit(1);
  if (!proj) throw new Error('Dev project not found');

  const entries = listWorkspaceFiles(devProjectId, '.', false);
  const files = entries.filter((e) => !e.isDir).map((e) => ({ relPath: e.relPath, sizeBytes: e.sizeBytes }));
  const directories = entries.filter((e) => e.isDir).map((e) => e.relPath);
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
  const dbFiles = await db.select().from(devFiles).where(eq(devFiles.devProjectId, devProjectId));

  return {
    project: {
      id: proj.id,
      name: proj.name,
      techStack: proj.techStack,
      status: proj.status,
      workspaceRelPath: proj.workspaceRelPath,
    },
    totalFiles: files.length,
    totalBytes,
    directories,
    files,
    trackedFilesCount: dbFiles.length,
  };
}

export async function getFileVersionHistory(devProjectId: number, relPath: string) {
  const { normalizedRel } = resolveWorkspacePath(devProjectId, relPath);
  return db
    .select({
      id: devFileVersions.id,
      version: devFileVersions.version,
      sha256: devFileVersions.sha256,
      authorAgent: devFileVersions.authorAgent,
      changeSummary: devFileVersions.changeSummary,
      createdAt: devFileVersions.createdAt,
      content: devFileVersions.content,
    })
    .from(devFileVersions)
    .where(and(eq(devFileVersions.devProjectId, devProjectId), eq(devFileVersions.relPath, normalizedRel)))
    .orderBy(desc(devFileVersions.version))
    .limit(20);
}

export function createWorkspaceZip(devProjectId: number, slug: string): { filename: string; buffer: Buffer; fileCount: number } {
  const entries = listWorkspaceFiles(devProjectId, '.', false).filter((e) => !e.isDir);
  const zipEntries: ZipEntryInput[] = [];
  for (const e of entries) {
    const { absPath } = resolveWorkspacePath(devProjectId, e.relPath);
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.statSync(absPath);
    if (stat.size > 5 * 1024 * 1024) continue; // skip huge binaries
    zipEntries.push({
      name: `${slug}/${e.relPath}`,
      content: fs.readFileSync(absPath),
    });
  }
  const buffer = buildZipBuffer(zipEntries);
  return {
    filename: `${slug}.zip`,
    buffer,
    fileCount: zipEntries.length,
  };
}
