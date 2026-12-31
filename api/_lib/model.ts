export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

export function resolveGeminiModel(): string {
  return process.env['GEMINI_MODEL']?.trim() || DEFAULT_GEMINI_MODEL;
}
