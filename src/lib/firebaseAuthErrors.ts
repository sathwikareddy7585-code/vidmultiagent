export interface FirebaseAuthErrorDetails {
  code: string;
  title: string;
  message: string;
  action?: string;
  isUnauthorizedDomain: boolean;
  isRetryable: boolean;
  currentHostname: string;
  projectId: string;
  consoleUrl: string;
}

export interface FirebaseConfigValidation {
  valid: boolean;
  missingFields: string[];
  hasStorageBucket: boolean;
  hasFirestoreDatabaseId: boolean;
}

export const CANONICAL_PRODUCTION_DOMAIN = 'vidmultiagent.vercel.app';
export const CANONICAL_PRODUCTION_URL = `https://${CANONICAL_PRODUCTION_DOMAIN}`;

export function getCurrentHostname(): string {
  if (typeof window === 'undefined') return '';
  return (window.location.hostname || '').trim().toLowerCase();
}

export function isVercelPreviewHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized.endsWith('.vercel.app') && normalized !== CANONICAL_PRODUCTION_DOMAIN;
}

/**
 * Strips invisible zero-width characters / BOM and leading/trailing whitespace
 * (including non-breaking spaces) and lowercases email addresses without mutating
 * legitimate characters inside the address.
 */
export function normalizeEmailInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim()
    .toLowerCase();
}

export interface EmailValidationResult {
  normalized: string;
  valid: boolean;
  errorCode: 'auth/missing-email' | 'auth/invalid-email' | null;
}

export function validateEmailInput(raw: unknown): EmailValidationResult {
  const normalized = normalizeEmailInput(raw);
  if (!normalized) {
    return { normalized, valid: false, errorCode: 'auth/missing-email' };
  }
  if (/\s/.test(normalized) || normalized.includes('..')) {
    return { normalized, valid: false, errorCode: 'auth/invalid-email' };
  }
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const valid = emailPattern.test(normalized);
  if (!valid) {
    return { normalized, valid: false, errorCode: 'auth/invalid-email' };
  }
  const [local, domain] = normalized.split('@');
  if (!local || !domain || domain.startsWith('.') || domain.endsWith('.') || local.startsWith('.') || local.endsWith('.')) {
    return { normalized, valid: false, errorCode: 'auth/invalid-email' };
  }
  return { normalized, valid: true, errorCode: null };
}

export function getFirebaseAuthConsoleUrl(projectId: string): string {
  return `https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/authentication/settings`;
}

export function isHostnameAuthorized(hostname: string, authorizedDomains: string[]): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return false;
  return authorizedDomains.some((entry) => {
    const clean = entry.trim().toLowerCase();
    return clean === normalized;
  });
}

export function validateFirebaseConfigShape(config: Record<string, unknown>): FirebaseConfigValidation {
  const requiredFields = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId'];
  const missingFields = requiredFields.filter((field) => {
    const val = config[field];
    return typeof val !== 'string' || val.trim().length === 0;
  });
  const hasStorageBucket = typeof config.storageBucket === 'string' && config.storageBucket.trim().length > 0;
  const hasFirestoreDatabaseId =
    typeof config.firestoreDatabaseId === 'string' && config.firestoreDatabaseId.trim().length > 0;

  return {
    valid: missingFields.length === 0,
    missingFields,
    hasStorageBucket,
    hasFirestoreDatabaseId,
  };
}

export function extractFirebaseAuthCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const match = msg.match(/\((auth\/[a-z0-9-]+)\)/i) ?? msg.match(/(auth\/[a-z0-9-]+)/i);
  if (match) return match[1].toLowerCase();
  const upper = msg.toUpperCase();
  if (upper.includes('PASSWORD_LOGIN_DISABLED') || upper.includes('OPERATION_NOT_ALLOWED')) {
    return 'auth/operation-not-allowed';
  }
  if (upper.includes('CONFIGURATION_NOT_FOUND')) {
    return 'auth/configuration-not-found';
  }
  if (upper.includes('INVALID_LOGIN_CREDENTIALS') || upper.includes('INVALID_PASSWORD')) {
    return 'auth/invalid-credential';
  }
  if (upper.includes('EMAIL_EXISTS')) {
    return 'auth/email-already-in-use';
  }
  if (upper.includes('MISSING_EMAIL')) {
    return 'auth/missing-email';
  }
  if (upper.includes('INVALID_EMAIL')) {
    return 'auth/invalid-email';
  }
  if (upper.includes('USER_DISABLED')) {
    return 'auth/user-disabled';
  }
  if (upper.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
    return 'auth/too-many-requests';
  }
  if (upper.includes('UNAUTHORIZED_DOMAIN')) {
    return 'auth/unauthorized-domain';
  }
  return 'unknown';
}

export function mapFirebaseAuthError(
  error: unknown,
  projectId: string,
  hostnameOverride?: string,
): FirebaseAuthErrorDetails {
  const code = extractFirebaseAuthCode(error);
  const currentHostname = hostnameOverride ?? getCurrentHostname();
  const consoleUrl = getFirebaseAuthConsoleUrl(projectId);

  switch (code) {
    case 'auth/unauthorized-domain': {
      const isPreview = isVercelPreviewHostname(currentHostname);
      return {
        code,
        title: isPreview
          ? 'Vercel preview hostname not authorized'
          : 'This domain is not authorized for sign-in',
        message: isPreview
          ? `Firebase Authentication rejected sign-in from preview deployment "${currentHostname}" because it is not listed under Authorized domains for project "${projectId}". Production domain "${CANONICAL_PRODUCTION_DOMAIN}" is the canonical authorized origin.`
          : `Firebase Authentication rejected sign-in from "${currentHostname || 'this hostname'}" because it is not listed under Authorized domains for project "${projectId}".`,
        action: isPreview
          ? `Either open the canonical production app at ${CANONICAL_PRODUCTION_URL}, or manually add "${currentHostname}" in Firebase Console → Authentication → Settings → Authorized domains.`
          : 'Add this exact hostname in Firebase Console → Authentication → Settings → Authorized domains, save changes, and retry sign-in.',
        isUnauthorizedDomain: true,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    }
    case 'auth/popup-blocked':
      return {
        code,
        title: 'Sign-in popup was blocked',
        message: 'Your browser prevented the Google Sign-In window from opening.',
        action: 'Allow pop-ups for this site in your browser address bar, then click Retry authentication.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        code,
        title: 'Sign-in was canceled',
        message: 'The Google Sign-In window was closed before completing authentication.',
        action: 'Click Continue with Google to try again.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/network-request-failed':
      return {
        code,
        title: 'Network error during sign-in',
        message: 'AutoCompany could not reach Firebase Authentication.',
        action: 'Check your internet connection, VPN, or browser privacy extensions, then retry.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/operation-not-allowed':
      return {
        code,
        title: 'Sign-in provider is disabled',
        message: `This sign-in method is not yet enabled in Firebase project "${projectId}".`,
        action: 'Open Firebase Console → Authentication → Sign-in method and enable Google or Email/Password sign-in.',
        isUnauthorizedDomain: false,
        isRetryable: false,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return {
        code,
        title: 'Invalid sign-in credentials',
        message: 'The email, password, or Google credentials could not be verified.',
        action: 'Check your credentials or use Forgot Password / Google Sign-In to continue.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/email-already-in-use':
      return {
        code,
        title: 'Email already registered',
        message: 'An account with this email address already exists.',
        action: 'Switch to Email Sign In, use Forgot Password, or continue with Google.',
        isUnauthorizedDomain: false,
        isRetryable: false,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/weak-password':
      return {
        code,
        title: 'Password is too weak',
        message: 'Please choose a stronger password with at least 6 characters.',
        action: 'Enter a stronger password and submit again.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/invalid-email':
      return {
        code,
        title: 'Invalid email address',
        message: 'Please enter a valid email address format.',
        action: 'Check your email address for typos and try again.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/user-disabled':
      return {
        code,
        title: 'Account disabled',
        message: 'This founder account has been disabled by an administrator.',
        action: 'Contact your workspace administrator or check Firebase Console → Authentication → Users.',
        isUnauthorizedDomain: false,
        isRetryable: false,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/requires-recent-login':
      return {
        code,
        title: 'Recent authentication required',
        message: 'Please verify your identity again before completing this sensitive action.',
        action: 'Click Re-verify identity or sign out and sign back in.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/invalid-api-key':
    case 'auth/app-not-authorized':
      return {
        code,
        title: 'Firebase configuration mismatch',
        message: `The connected Firebase web app configuration for project "${projectId}" was rejected by Firebase Auth.`,
        action: 'Verify the project configuration in Firebase Console matches the connected web app.',
        isUnauthorizedDomain: false,
        isRetryable: false,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/configuration-not-found':
      return {
        code,
        title: 'Firebase Authentication is not configured',
        message: `Authentication settings were not found for Firebase project "${projectId}".`,
        action: 'Open Firebase Console → Authentication and click Get started, then enable Google or Email/Password sign-in.',
        isUnauthorizedDomain: false,
        isRetryable: false,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/internal-error':
      return {
        code,
        title: 'Firebase Authentication service error',
        message: 'Firebase Authentication returned an unexpected internal error while processing your request.',
        action: 'Check your network connection and browser privacy/popup blockers, wait a few seconds, and click Retry authentication.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/account-exists-with-different-credential':
      return {
        code,
        title: 'Account uses a different sign-in method',
        message: 'An account already exists with this email using a different authentication provider.',
        action: 'Sign in using the provider you originally used (for example, Google Sign-In).',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/missing-password':
      return {
        code,
        title: 'Password required',
        message: 'Please enter your password before submitting.',
        action: 'Type your password and try again.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/missing-email':
      return {
        code,
        title: 'Email address required',
        message: 'Please enter your email address before submitting.',
        action: 'Type a valid email address and try again.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    case 'auth/too-many-requests':
      return {
        code,
        title: 'Too many sign-in attempts',
        message: 'Firebase temporarily paused authentication requests due to repeated attempts.',
        action: 'Wait a minute before clicking Retry authentication.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
    default:
      return {
        code,
        title: 'Authentication failed',
        message: 'Unable to complete sign-in with Firebase Authentication right now.',
        action: 'Retry authentication or open the Firebase Console link if the issue persists.',
        isUnauthorizedDomain: false,
        isRetryable: true,
        currentHostname,
        projectId,
        consoleUrl,
      };
  }
}
