import type { User } from '@supabase/supabase-js';
import { formatSupabaseError, getSupabaseClient } from '../supabase.ts';
import { clampStr, LIMITS } from './constants.ts';
import { mapProfile } from './mappers.ts';
import type { SbUserProfile } from './types.ts';

export async function getUserProfile(uid: string): Promise<SbUserProfile | null> {
  const client = getSupabaseClient();
  const { data, error } = await client.from('profiles').select('*').eq('id', uid).maybeSingle();
  if (error) formatSupabaseError(error, 'profiles.get');
  return data ? mapProfile(data) : null;
}

export async function ensureUserProfile(user: User): Promise<SbUserProfile> {
  const client = getSupabaseClient();
  const displayName = clampStr(
    (user.user_metadata?.display_name as string | undefined) ||
      (user.user_metadata?.full_name as string | undefined) ||
      (user.email ? user.email.split('@')[0] : '') ||
      (user.is_anonymous ? 'Guest Founder' : 'Founder'),
    LIMITS.DISPLAY_NAME_MAX,
  );
  const payload = {
    id: user.id,
    email: user.email || null,
    display_name: displayName,
    photo_url: (user.user_metadata?.avatar_url as string | undefined)?.slice(0, LIMITS.PHOTO_URL_MAX) || null,
    is_anonymous: Boolean(user.is_anonymous),
    email_verified: Boolean(user.email_confirmed_at),
    last_login_at: new Date().toISOString(),
  };

  const { data, error } = await client
    .from('profiles')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) formatSupabaseError(error, 'profiles.upsert');
  return mapProfile(data);
}

export async function updateUserPreferences(
  uid: string,
  patch: Partial<Pick<SbUserProfile, 'theme' | 'displayName' | 'defaultCompanyId' | 'activeCompanyId'>>,
): Promise<void> {
  const client = getSupabaseClient();
  const update: Record<string, unknown> = {};
  if (patch.theme !== undefined) update.theme = patch.theme;
  if (patch.displayName !== undefined) update.display_name = clampStr(patch.displayName, LIMITS.DISPLAY_NAME_MAX);
  if (patch.defaultCompanyId !== undefined) update.default_company_id = patch.defaultCompanyId || null;
  if (patch.activeCompanyId !== undefined) update.active_company_id = patch.activeCompanyId || null;
  const { error } = await client.from('profiles').update(update).eq('id', uid);
  if (error) formatSupabaseError(error, 'profiles.update');
}
