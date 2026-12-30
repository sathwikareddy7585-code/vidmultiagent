import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const googleAuthProvider = new GoogleAuthProvider();
export const firebaseMeta = {
  projectId: firebaseConfig.projectId,
  authDomain: firebaseConfig.authDomain,
  firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
  storageBucket: firebaseConfig.storageBucket,
};

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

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
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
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
      databaseId: firebaseConfig.firestoreDatabaseId,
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
        databaseId: firebaseConfig.firestoreDatabaseId,
        error: 'Client is offline. Check Firebase configuration and network connectivity.',
      };
      return lastConnectionResult;
    }
    const isPermDeniedSignedOut = msg.toLowerCase().includes('permission') && !auth.currentUser;
    lastConnectionResult = {
      reachable: isPermDeniedSignedOut,
      checkedAt,
      databaseId: firebaseConfig.firestoreDatabaseId,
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
