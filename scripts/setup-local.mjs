import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * AutoCompany Local-First Credential & Workspace Bootstrap Script
 *
 * Generates cryptographically secure local authentication secrets inside `.env.local`
 * (gitignored) without requiring any third-party accounts or paid services.
 * Existing values are preserved and never overwritten.
 *
 * Usage:
 *   npm run setup:local
 *   node scripts/setup-local.mjs
 */

const rootDir = process.cwd();
const envPath = path.join(rootDir, '.env.local');
const workspaceDir = path.join(rootDir, 'workspace');
const dataDir = path.join(rootDir, 'data');

fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

function parseEnvFile(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    map.set(key, val);
  }
  return map;
}

function generateSecret() {
  return crypto.randomBytes(32).toString('hex');
}

const existingText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const existingMap = parseEnvFile(existingText);

const desiredDefaults = [
  ['EXECUTION_PROVIDER', 'local_docker'],
  ['EXECUTION_WORKER_URL', 'http://127.0.0.1:4100'],
  ['ENABLE_LOCAL_SANDBOX', 'true'],
  ['WORKSPACE_ROOT', './workspace'],
  ['DATABASE_URL', 'sqlite:./data/autocompany.db'],
  ['QUEUE_BACKEND', 'local_db'],
  ['PREVIEW_PUBLIC_BASE_URL', 'http://127.0.0.1'],
];

const generatedSecrets = [
  ['JWT_SECRET', generateSecret],
  ['EXECUTION_WORKER_TOKEN', generateSecret],
  ['INTERNAL_SERVICE_SECRET', generateSecret],
];

const addedLines = [];
const keptKeys = [];
const createdKeys = [];

if (!existingText) {
  addedLines.push('# AutoCompany local-first configuration (auto-generated, gitignored)');
  addedLines.push('# No third-party sandbox, GitHub, Redis, or OpenAI keys are required.');
  addedLines.push('');
  addedLines.push('# Required only if not already injected by Google AI Studio:');
  if (!process.env.GEMINI_API_KEY) {
    addedLines.push('GEMINI_API_KEY=');
  }
  addedLines.push('');
}

for (const [key, defaultValue] of desiredDefaults) {
  if (existingMap.has(key) && existingMap.get(key) !== '') {
    keptKeys.push(key);
  } else {
    addedLines.push(`${key}=${defaultValue}`);
    createdKeys.push(key);
  }
}

for (const [key, makeVal] of generatedSecrets) {
  if (existingMap.has(key) && existingMap.get(key) !== '') {
    keptKeys.push(key);
  } else {
    addedLines.push(`${key}=${makeVal()}`);
    createdKeys.push(key);
  }
}

if (addedLines.length > 0) {
  const prefix = existingText && !existingText.endsWith('\n') ? '\n' : '';
  const finalContent = `${existingText}${prefix}${addedLines.join('\n')}\n`;
  fs.writeFileSync(envPath, finalContent, { encoding: 'utf8', mode: 0o600 });
  // Ensure strict owner-only permissions on POSIX systems
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Windows NTFS ignores POSIX chmod; file stays user-local and gitignored.
  }
}

console.log('AutoCompany local setup complete.');
console.log(`- Env file: ${path.relative(rootDir, envPath)} (gitignored)`);
console.log(`- Workspace folder: ${path.relative(rootDir, workspaceDir)}/`);
console.log(`- Data folder: ${path.relative(rootDir, dataDir)}/`);
console.log(`- Keys added: ${createdKeys.length > 0 ? createdKeys.join(', ') : 'none (all already set)'}`);
console.log(`- Keys preserved: ${keptKeys.length > 0 ? keptKeys.join(', ') : 'none'}`);
console.log('');
console.log('Next step (with Docker Desktop running):');
console.log('  docker compose up --build');
console.log('');
console.log('Note: Generated secret values are intentionally not printed to the terminal.');
