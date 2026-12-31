import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type UserCredential,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  CANONICAL_PRODUCTION_DOMAIN,
  CANONICAL_PRODUCTION_URL,
  getCurrentHostname,
  getFirebaseAuthConsoleUrl,
  isHostnameAuthorized,
  isVercelPreviewHostname,
  validateEmailInput,
  validateFirebaseConfigShape,
} from './firebaseAuthErrors.ts';
import { isJsonContentType, safeParseJsonResponse } from './apiClient.ts';

const rawEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : ({} as ImportMetaEnv);

const resolvedFirebaseConfig = {
  apiKey: rawEnv.VITE_FIREBASE_API_KEY?.trim() || firebaseConfig.apiKey,
  authDomain: rawEnv.VITE_FIREBASE_AUTH_DOMAIN?.trim() || firebaseConfig.authDomain,
  projectId: rawEnv.VITE_FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId,
  storageBucket: rawEnv.VITE_FIREBASE_STORAGE_BUCKET?.trim() || firebaseConfig.storageBucket,
  messagingSenderId: rawEnv.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || firebaseConfig.messagingSenderId,
  appId: rawEnv.VITE_FIREBASE_APP_ID?.trim() || firebaseConfig.appId,
  firestoreDatabaseId:
    rawEnv.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim() || firebaseConfig.firestoreDatabaseId,
};

export const firebaseConfigValidation = validateFirebaseConfigShape(
  resolvedFirebaseConfig as unknown as Record<string, unknown>,
);

if (!firebaseConfigValidation.valid) {
  console.error(
    'Firebase configuration is missing required fields:',
    firebaseConfigValidation.missingFields.join(', '),
  );
}

const app = getApps().length ? getApp() : initializeApp(resolvedFirebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, resolvedFirebaseConfig.firestoreDatabaseId);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const firebaseMeta = {
  projectId: resolvedFirebaseConfig.projectId,
  authDomain: resolvedFirebaseConfig.authDomain,
  firestoreDatabaseId: resolvedFirebaseConfig.firestoreDatabaseId,
  storageBucket: resolvedFirebaseConfig.storageBucket,
  authConsoleUrl: getFirebaseAuthConsoleUrl(resolvedFirebaseConfig.projectId),
  canonicalProductionDomain: CANONICAL_PRODUCTION_DOMAIN,
  canonicalProductionUrl: CANONICAL_PRODUCTION_URL,
};

// Persist authenticated sessions across page reloads when browser storage is permitted
const persistenceReady = setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('Browser local auth persistence unavailable; falling back to default:', err);
});

let pendingSignIn: Promise<UserCredential> | null = null;

export const signInWithGoogle = async (): Promise<UserCredential> => {
  await persistenceReady;
  if (pendingSignIn) return pendingSignIn;
  pendingSignIn = signInWithPopup(auth, googleAuthProvider, browserPopupRedirectResolver).finally(
    () => {
      pendingSignIn = null;
    },
  );
  return pendingSignIn;
};

function createTypedAuthError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function getActionContinueUrl(): string {
  if (typeof window === 'undefined') return CANONICAL_PRODUCTION_URL;
  const host = getCurrentHostname();
  if (isVercelPreviewHostname(host)) {
    return CANONICAL_PRODUCTION_URL;
  }
  return window.location.origin || CANONICAL_PRODUCTION_URL;
}

export const signInWithEmail = async (email: string, password: string): Promise<UserCredential> => {
  await persistenceReady;
  const check = validateEmailInput(email);
  if (!check.valid) {
    throw createTypedAuthError(
      check.errorCode ?? 'auth/invalid-email',
      check.errorCode === 'auth/missing-email'
        ? 'Email address is required.'
        : 'Please enter a valid email address format.',
    );
  }
  if (!password) {
    throw createTypedAuthError('auth/missing-password', 'Password is required.');
  }
  return signInWithEmailAndPassword(auth, check.normalized, password);
};

export interface RegisterWithEmailResult {
  credential: UserCredential;
  verificationEmailSent: boolean;
  verificationWarning?: string;
}

export const registerWithEmail = async (
  email: string,
  password: string,
  displayName: string,
): Promise<RegisterWithEmailResult> => {
  await persistenceReady;
  const check = validateEmailInput(email);
  if (!check.valid) {
    throw createTypedAuthError(
      check.errorCode ?? 'auth/invalid-email',
      check.errorCode === 'auth/missing-email'
        ? 'Email address is required.'
        : 'Please enter a valid email address format.',
    );
  }
  if (!password) {
    throw createTypedAuthError('auth/missing-password', 'Password is required.');
  }
  const cred = await createUserWithEmailAndPassword(auth, check.normalized, password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 120) });
  }
  let verificationEmailSent = false;
  let verificationWarning: string | undefined;
  try {
    await sendEmailVerification(cred.user, { url: getActionContinueUrl() });
    verificationEmailSent = true;
  } catch (err) {
    verificationWarning =
      err instanceof Error ? err.message : 'Unable to send verification email automatically.';
  }
  return { credential: cred, verificationEmailSent, verificationWarning };
};

export const sendPasswordReset = async (email: string): Promise<void> => {
  const check = validateEmailInput(email);
  if (!check.valid) {
    throw createTypedAuthError(
      check.errorCode ?? 'auth/invalid-email',
      check.errorCode === 'auth/missing-email'
        ? 'Email address is required.'
        : 'Please enter a valid email address format.',
    );
  }
  return sendPasswordResetEmail(auth, check.normalized, { url: getActionContinueUrl() });
};

export const sendVerification = () => {
  if (!auth.currentUser) throw new Error('Please sign in first.');
  return sendEmailVerification(auth.currentUser, { url: getActionContinueUrl() });
};

export const reauthenticateWithGoogle = () => {
  if (!auth.currentUser) throw new Error('Please sign in first.');
  return reauthenticateWithPopup(auth.currentUser, googleAuthProvider, browserPopupRedirectResolver);
};

export const logOut = () => signOut(auth);

export interface DomainAuthorizationCheck {
  checkedAt: string;
  hostname: string;
  projectId: string;
  authDomain: string;
  authorized: boolean | null;
  authorizedDomains: string[];
  isVercelPreview: boolean;
  canonicalProductionDomain: string;
  canonicalProductionUrl: string;
  consoleUrl: string;
  error?: string;
}

export async function checkAuthorizedDomain(): Promise<DomainAuthorizationCheck> {
  const hostname = getCurrentHostname();
  const checkedAt = new Date().toISOString();
  const consoleUrl = getFirebaseAuthConsoleUrl(resolvedFirebaseConfig.projectId);
  const isVercelPreview = isVercelPreviewHostname(hostname);

  if (!firebaseConfigValidation.valid) {
    return {
      checkedAt,
      hostname,
      projectId: resolvedFirebaseConfig.projectId,
      authDomain: resolvedFirebaseConfig.authDomain,
      authorized: false,
      authorizedDomains: [],
      isVercelPreview,
      canonicalProductionDomain: CANONICAL_PRODUCTION_DOMAIN,
      canonicalProductionUrl: CANONICAL_PRODUCTION_URL,
      consoleUrl,
      error: `Missing required Firebase config fields: ${firebaseConfigValidation.missingFields.join(', ')}.`,
    };
  }

  try {
    const res = await fetch(
      `https://www.googleapis.com/identitytoolkit/v3/relyingparty/getProjectConfig?key=${encodeURIComponent(resolvedFirebaseConfig.apiKey)}`,
      { method: 'GET' },
    );
    if (!res.ok) {
      return {
        checkedAt,
        hostname,
        projectId: resolvedFirebaseConfig.projectId,
        authDomain: resolvedFirebaseConfig.authDomain,
        authorized: null,
        authorizedDomains: [],
        isVercelPreview,
        canonicalProductionDomain: CANONICAL_PRODUCTION_DOMAIN,
        canonicalProductionUrl: CANONICAL_PRODUCTION_URL,
        consoleUrl,
        error: `Unable to verify authorized domains (HTTP ${res.status}).`,
      };
    }
    const data = isJsonContentType(res)
      ? await safeParseJsonResponse<{ authorizedDomains?: string[] }>(res, 'identitytoolkit:getProjectConfig')
      : {};
    const authorizedDomains = Array.isArray(data.authorizedDomains) ? data.authorizedDomains : [];
    const authorized = hostname ? isHostnameAuthorized(hostname, authorizedDomains) : null;
    return {
      checkedAt,
      hostname,
      projectId: resolvedFirebaseConfig.projectId,
      authDomain: resolvedFirebaseConfig.authDomain,
      authorized,
      authorizedDomains,
      isVercelPreview,
      canonicalProductionDomain: CANONICAL_PRODUCTION_DOMAIN,
      canonicalProductionUrl: CANONICAL_PRODUCTION_URL,
      consoleUrl,
    };
  } catch (err) {
    return {
      checkedAt,
      hostname,
      projectId: resolvedFirebaseConfig.projectId,
      authDomain: resolvedFirebaseConfig.authDomain,
      authorized: null,
      authorizedDomains: [],
      isVercelPreview,
      canonicalProductionDomain: CANONICAL_PRODUCTION_DOMAIN,
      canonicalProductionUrl: CANONICAL_PRODUCTION_URL,
      consoleUrl,
      error: err instanceof Error ? err.message : 'Network error checking domain authorization.',
    };
  }
}

export interface EmailPasswordProviderStatus {
  checkedAt: string;
  enabled: boolean | null;
  reason?: string;
  providersConsoleUrl: string;
}

export async function checkEmailPasswordProviderStatus(): Promise<EmailPasswordProviderStatus> {
  const checkedAt = new Date().toISOString();
  const providersConsoleUrl = `https://console.firebase.google.com/project/${encodeURIComponent(resolvedFirebaseConfig.projectId)}/authentication/providers`;

  if (!firebaseConfigValidation.valid) {
    return {
      checkedAt,
      enabled: false,
      reason: 'Missing required Firebase configuration fields.',
      providersConsoleUrl,
    };
  }

  try {
    // Read-only probe against a reserved .invalid email; never creates an account.
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(resolvedFirebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'provider-status-check@example.invalid',
          password: 'status-check-only-no-account',
          returnSecureToken: false,
        }),
      },
    );
    const data = isJsonContentType(res)
      ? await safeParseJsonResponse<{ error?: { message?: string } }>(res, 'identitytoolkit:signInWithPassword')
      : {};
    const errMsg = String(data?.error?.message || '').toUpperCase();
    if (errMsg.includes('PASSWORD_LOGIN_DISABLED') || errMsg.includes('OPERATION_NOT_ALLOWED')) {
      return {
        checkedAt,
        enabled: false,
        reason: 'Email/Password sign-in is disabled in Firebase Console.',
        providersConsoleUrl,
      };
    }
    if (errMsg.includes('CONFIGURATION_NOT_FOUND')) {
      return {
        checkedAt,
        enabled: false,
        reason: 'Firebase Authentication is not fully initialized for this project.',
        providersConsoleUrl,
      };
    }
    if (
      errMsg.includes('INVALID_LOGIN_CREDENTIALS') ||
      errMsg.includes('EMAIL_NOT_FOUND') ||
      errMsg.includes('INVALID_PASSWORD') ||
      errMsg.includes('USER_DISABLED')
    ) {
      return {
        checkedAt,
        enabled: true,
        providersConsoleUrl,
      };
    }
    return {
      checkedAt,
      enabled: null,
      reason: errMsg || `Unexpected status (HTTP ${res.status}).`,
      providersConsoleUrl,
    };
  } catch (err) {
    return {
      checkedAt,
      enabled: null,
      reason: err instanceof Error ? err.message : 'Network error checking provider status.',
      providersConsoleUrl,
    };
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.includes('Quota exceeded') || msg.includes('resource-exhausted');
}

export function getFirestoreUpgradeUrl(): string {
  return `https://console.firebase.google.com/project/${resolvedFirebaseConfig.projectId}/firestore/databases/${resolvedFirebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: isQuotaExceededError(error)
      ? `${rawMessage} (Daily free-tier quota resets at midnight Pacific. Upgrade URL: ${getFirestoreUpgradeUrl()})`
      : rawMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface ConnectionTestResult {
  reachable: boolean;
  checkedAt: string;
  databaseId: string;
  error?: string;
}

let lastConnectionResult: ConnectionTestResult | null = null;

export function getLastConnectionResult(): ConnectionTestResult | null {
  return lastConnectionResult;
}

export async function testConnection(): Promise<ConnectionTestResult> {
  const checkedAt = new Date().toISOString();
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    lastConnectionResult = {
      reachable: true,
      checkedAt,
      databaseId: resolvedFirebaseConfig.firestoreDatabaseId,
    };
    return lastConnectionResult;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    // Permission denied before sign-in still confirms Firestore endpoint is reachable
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      lastConnectionResult = {
        reachable: false,
        checkedAt,
        databaseId: resolvedFirebaseConfig.firestoreDatabaseId,
        error: 'Client is offline. Check Firebase configuration and network connectivity.',
      };
      return lastConnectionResult;
    }
    const isPermDeniedSignedOut = msg.toLowerCase().includes('permission') && !auth.currentUser;
    lastConnectionResult = {
      reachable: isPermDeniedSignedOut,
      checkedAt,
      databaseId: resolvedFirebaseConfig.firestoreDatabaseId,
      error: isPermDeniedSignedOut ? undefined : msg,
    };
    return lastConnectionResult;
  }
}

// Run startup connectivity probe once auth state is ready
void auth.authStateReady().then(() => testConnection());

export async function getAuthToken(): Promise<string> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in to continue.');
  }
  return user.getIdToken();
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAuthToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
