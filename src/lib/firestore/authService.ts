import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType, signInWithGoogle } from '../firebase.ts';
import { clampStr, LIMITS } from './constants.ts';
import type { FsUserProfile } from './types.ts';

export async function getUserProfile(uid: string): Promise<FsUserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? (snap.data() as FsUserProfile) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function ensureUserProfile(fbUser: User): Promise<FsUserProfile> {
  const path = `users/${fbUser.uid}`;
  try {
    const ref = doc(db, 'users', fbUser.uid);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        emailVerified: fbUser.emailVerified,
        lastLoginAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return (await getDoc(ref)).data() as FsUserProfile;
    }

    const email = clampStr(fbUser.email || 'unknown@local', LIMITS.EMAIL_MAX);
    const displayName = clampStr(
      fbUser.displayName || email.split('@')[0] || 'Founder',
      LIMITS.DISPLAY_NAME_MAX,
    );
    const payload: Record<string, unknown> = {
      uid: fbUser.uid,
      email,
      displayName,
      role: 'founder',
      theme: 'dark',
      accountStatus: 'active',
      emailVerified: fbUser.emailVerified,
      lastLoginAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (fbUser.photoURL) {
      payload.photoURL = clampStr(fbUser.photoURL, LIMITS.PHOTO_URL_MAX);
    }

    await setDoc(ref, payload);
    const created = await getDoc(ref);
    return created.data() as FsUserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserPreferences(
  patch: {
    displayName?: string;
    theme?: 'dark' | 'light';
    defaultCompanyId?: string;
    activeCompanyId?: string;
  },
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Please sign in first.');
  const path = `users/${uid}`;
  try {
    const updateData: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (patch.displayName !== undefined) {
      updateData.displayName = clampStr(patch.displayName, LIMITS.DISPLAY_NAME_MAX) || 'Founder';
    }
    if (patch.theme !== undefined) {
      updateData.theme = patch.theme;
    }
    if (patch.defaultCompanyId !== undefined) {
      updateData.defaultCompanyId = clampStr(patch.defaultCompanyId, LIMITS.ID_MAX);
    }
    if (patch.activeCompanyId !== undefined) {
      updateData.activeCompanyId = clampStr(patch.activeCompanyId, LIMITS.ID_MAX);
    }
    await updateDoc(doc(db, 'users', uid), updateData);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function signInWithGoogleAndInit(): Promise<FsUserProfile> {
  const cred = await signInWithGoogle();
  return ensureUserProfile(cred.user);
}
