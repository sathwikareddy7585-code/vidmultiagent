// Verbatim validation bounds synchronized with firebase-blueprint.json and firestore.rules

export const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;
export const SLUG_PATTERN = /^[a-z0-9\-]+$/;
export const CODE_PATTERN = /^[A-Z0-9_\-]+$/;
export const SHA256_PATTERN = /^[a-f0-9]*$/;

export const LIMITS = {
  ID_MAX: 128,
  EMAIL_MAX: 254,
  DISPLAY_NAME_MAX: 120,
  PHOTO_URL_MAX: 500,
  COMPANY_NAME_MAX: 120,
  INDUSTRY_MAX: 100,
  DESCRIPTION_MAX: 2000,
  INITIAL_IDEA_MAX: 4000,
  COMPANY_SIZE_MAX: 80,
  OPS_PREFS_MAX: 160,
  GOALS_MAX: 1000,
  CUSTOMERS_MAX: 1000,
  CEO_PLAN_MAX: 16000,
  DEPT_NAME_MAX: 120,
  DEPT_SLUG_MAX: 80,
  DEPT_CODE_MAX: 16,
  DEPT_DESC_MAX: 1500,
  KPI_SUMMARY_MAX: 1000,
  EMP_CODE_MAX: 32,
  AGENT_RESPS_MAX: 2000,
  AGENT_PROMPT_MAX: 8000,
  AGENT_SUMMARY_MAX: 500,
  AGENT_SKILLS_MAX: 20,
  AGENT_SKILL_LEN_MAX: 80,
  PROJECT_NAME_MAX: 140,
  PROJECT_DESC_MAX: 4000,
  TECH_STACK_MAX: 200,
  STAGE_MAX: 120,
  TASK_TITLE_MAX: 200,
  TASK_DESC_MAX: 4000,
  TASK_OUTPUT_MAX: 16000,
  TASK_REVIEW_MAX: 4000,
  TASK_DEPS_MAX: 20,
  WORKFLOW_NAME_MAX: 140,
  CHECKPOINT_MAX: 8000,
  ERROR_MSG_MAX: 2000,
  ARTIFACT_TITLE_MAX: 200,
  ARTIFACT_PATH_MAX: 300,
  ARTIFACT_PREVIEW_MAX: 64000,
  ARTIFACT_MAX_BYTES: 950000,
  LOG_MSG_MAX: 4000,
  TEST_SUITE_MAX: 140,
  TEST_OUTPUT_MAX: 8000,
  MSG_CHANNEL_MAX: 80,
  MSG_CONTENT_MAX: 8000,
  MEETING_TITLE_MAX: 200,
  MEETING_TOPIC_MAX: 1000,
  MEETING_SUMMARY_MAX: 8000,
  MEETING_AGENDA_MAX: 20,
  MEETING_AGENDA_ITEM_MAX: 200,
  DECISION_TITLE_MAX: 200,
  DECISION_RATIONALE_MAX: 4000,
  APPROVAL_TITLE_MAX: 200,
  APPROVAL_DESC_MAX: 4000,
  APPROVAL_NOTES_MAX: 2000,
  MEMORY_TITLE_MAX: 200,
  MEMORY_CONTENT_MAX: 8000,
  MEMORY_TAGS_MAX: 12,
  MEMORY_TAG_LEN_MAX: 40,
  NOTIF_TITLE_MAX: 160,
  NOTIF_MSG_MAX: 1000,
  AUDIT_ACTION_MAX: 120,
  AUDIT_DETAILS_MAX: 2000,
  LIST_QUERY_DEFAULT_LIMIT: 50,
} as const;

export function clampStr(value: string | null | undefined, maxLen: number): string {
  const s = (value ?? '').toString().trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export function sanitizeId(raw: string, fallbackPrefix = 'id'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, LIMITS.ID_MAX);
  if (!cleaned || !ID_PATTERN.test(cleaned)) {
    return `${fallbackPrefix}_${Date.now()}`;
  }
  return cleaned;
}

export function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LIMITS.DEPT_SLUG_MAX);
  return cleaned.length >= 2 ? cleaned : 'dept';
}

export function sanitizeCode(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, LIMITS.DEPT_CODE_MAX);
  return cleaned.length >= 2 ? cleaned : 'DEPT';
}

export function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return sanitizeId(`${prefix}_${Date.now()}_${rand}`, prefix);
}

export function clampStringArray(items: string[] | undefined, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((x) => clampStr(String(x), maxLen))
    .filter((x) => x.length > 0)
    .slice(0, maxItems);
}

export async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}
