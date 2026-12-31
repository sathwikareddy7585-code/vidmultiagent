import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  checkAuthorizedDomain,
  checkEmailPasswordProviderStatus,
  firebaseMeta,
  registerWithEmail,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  type DomainAuthorizationCheck,
  type EmailPasswordProviderStatus,
} from '../lib/firebase.ts';
import {
  CANONICAL_PRODUCTION_DOMAIN,
  CANONICAL_PRODUCTION_URL,
  getCurrentHostname,
  isVercelPreviewHostname,
  mapFirebaseAuthError,
  normalizeEmailInput,
  validateEmailInput,
  type FirebaseAuthErrorDetails,
} from '../lib/firebaseAuthErrors.ts';

type AuthMode = 'google' | 'email_signin' | 'register' | 'reset';

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for iframe clipboard restrictions
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function AuthLanding() {
  const [mode, setMode] = useState<AuthMode>('google');
  const [loading, setLoading] = useState(false);
  const [checkingDomain, setCheckingDomain] = useState(false);
  const [errorDetails, setErrorDetails] = useState<FirebaseAuthErrorDetails | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [domainCheck, setDomainCheck] = useState<DomainAuthorizationCheck | null>(null);
  const [providerStatus, setProviderStatus] = useState<EmailPasswordProviderStatus | null>(null);
  const [checkingProvider, setCheckingProvider] = useState(false);
  const [copied, setCopied] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const runProviderCheck = async () => {
    setCheckingProvider(true);
    try {
      const status = await checkEmailPasswordProviderStatus();
      setProviderStatus(status);
    } finally {
      setCheckingProvider(false);
    }
  };

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setErrorDetails((prev) => (prev?.isUnauthorizedDomain ? prev : null));
    setNotice(null);
    if ((next === 'email_signin' || next === 'register') && !providerStatus && !checkingProvider) {
      void runProviderCheck();
    }
  };

  const runDomainCheck = async () => {
    setCheckingDomain(true);
    try {
      const result = await checkAuthorizedDomain();
      setDomainCheck(result);
      if (result.authorized === true) {
        setErrorDetails((prev) => (prev?.isUnauthorizedDomain ? null : prev));
      }
    } finally {
      setCheckingDomain(false);
    }
  };

  useEffect(() => {
    void runDomainCheck();
  }, []);

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setErrorDetails(null);
    setNotice(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, firebaseMeta.projectId);
      setErrorDetails(mapped);
      if (mapped.isUnauthorizedDomain) {
        void runDomainCheck();
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailCheck = validateEmailInput(email);
    const cleanedEmail = emailCheck.normalized;
    if (cleanedEmail !== email) {
      setEmail(cleanedEmail);
    }
    setErrorDetails(null);
    setNotice(null);
    if (!emailCheck.valid) {
      setErrorDetails(
        mapFirebaseAuthError(
          { code: emailCheck.errorCode ?? 'auth/invalid-email' },
          firebaseMeta.projectId,
        ),
      );
      return;
    }
    if (mode !== 'reset' && !password) {
      setErrorDetails(mapFirebaseAuthError({ code: 'auth/missing-password' }, firebaseMeta.projectId));
      return;
    }
    if (mode === 'register') {
      if (password.length < 6) {
        setErrorDetails(mapFirebaseAuthError({ code: 'auth/weak-password' }, firebaseMeta.projectId));
        return;
      }
      if (password !== confirmPassword) {
        setErrorDetails({
          code: 'auth/password-mismatch',
          title: 'Passwords do not match',
          message: 'Please ensure both password fields match before creating your account.',
          action: 'Re-enter your password confirmation and submit again.',
          isUnauthorizedDomain: false,
          isRetryable: true,
          currentHostname: getCurrentHostname(),
          projectId: firebaseMeta.projectId,
          consoleUrl: firebaseMeta.authConsoleUrl,
        });
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'email_signin') {
        await signInWithEmail(cleanedEmail, password);
      } else if (mode === 'register') {
        const result = await registerWithEmail(cleanedEmail, password, displayName);
        setNotice(
          result.verificationEmailSent
            ? `Account created. A verification email was sent to ${cleanedEmail}. Please verify your email address so Firestore saves are enabled.`
            : `Account created for ${cleanedEmail}, but we could not send the verification email automatically (${result.verificationWarning ?? 'unknown error'}). Use the resend button after signing in.`,
        );
      } else if (mode === 'reset') {
        await sendPasswordReset(cleanedEmail);
        setNotice(
          `Password reset email requested for ${cleanedEmail}. If an account exists, check your inbox and spam folder.`,
        );
      }
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, firebaseMeta.projectId);
      setErrorDetails(mapped);
      if (mapped.isUnauthorizedDomain) {
        void runDomainCheck();
      }
      if (mapped.code === 'auth/operation-not-allowed') {
        void runProviderCheck();
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCopyHostname = async () => {
    const host = errorDetails?.currentHostname || domainCheck?.hostname || getCurrentHostname();
    const ok = await copyTextSafe(host);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const activeHost = errorDetails?.currentHostname || domainCheck?.hostname || getCurrentHostname();
  const isPreviewHost = domainCheck?.isVercelPreview ?? isVercelPreviewHostname(activeHost);
  const showDomainCard =
    Boolean(errorDetails?.isUnauthorizedDomain) ||
    (domainCheck?.authorized === false &&
      errorDetails?.code !== 'auth/invalid-email' &&
      errorDetails?.code !== 'auth/missing-email');
  const signInMethodUrl = `https://console.firebase.google.com/project/${encodeURIComponent(firebaseMeta.projectId)}/authentication/providers`;

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-slate-50 dark:bg-[#0B0F1A] text-slate-900 dark:text-slate-100">
      {/* Left Brand / Visual Panel */}
      <div className="relative hidden lg:flex lg:col-span-7 flex-col justify-between overflow-hidden bg-slate-950">
        {!imgFailed ? (
          <img
            src="/src/assets/images/hq_command_hero_1798556739072.jpg"
            alt="AutoCompany executive boardroom"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-70"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-950 via-indigo-950/60 to-slate-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F1A] via-[#0B0F1A]/50 to-[#0B0F1A]/40" />

        <div className="relative z-10 p-10">
          <span className="font-display text-lg font-semibold tracking-tight text-white">
            AutoCompany
          </span>
        </div>

        <div className="relative z-10 p-10 max-w-2xl">
          <h1 className="text-4xl font-semibold tracking-tight text-white text-balance leading-tight">
            Build and direct an autonomous AI organization under founder control.
          </h1>
          <p className="mt-4 text-base text-slate-300 leading-relaxed max-w-xl">
            Provision a CEO, executive leadership, eleven specialized departments, team leads, and operational AI employees—working inside real persistent workflows with mandatory founder approval gates.
          </p>
          <div className="mt-8 pt-6 border-t border-white/15 flex flex-wrap gap-x-8 gap-y-3 text-xs text-slate-300">
            <span>11 Core Departments</span>
            <span aria-hidden="true">·</span>
            <span>Real Multi-Agent Meetings</span>
            <span aria-hidden="true">·</span>
            <span>Firebase + PostgreSQL</span>
            <span aria-hidden="true">·</span>
            <span>Founder Approval Gates</span>
          </div>
        </div>
      </div>

      {/* Right Sign-In Column */}
      <div className="lg:col-span-5 flex flex-col justify-center px-8 py-12 sm:px-14">
        <div className="w-full max-w-md mx-auto">
          <div className="lg:hidden mb-8">
            <span className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
              AutoCompany
            </span>
          </div>

          <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Founder Workspace Sign In
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Sign in to create companies, convene AI board meetings, and review approval requests.
          </p>

          {/* Auth Mode Switcher */}
          <div className="mt-5 grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-[11px] font-medium">
            {([
              { id: 'google', label: 'Google' },
              { id: 'email_signin', label: 'Sign In' },
              { id: 'register', label: 'Register' },
              { id: 'reset', label: 'Reset' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchMode(tab.id)}
                className={`py-1.5 px-2 rounded-md transition-colors whitespace-nowrap ${
                  mode === tab.id
                    ? 'bg-white dark:bg-[#161E31] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Actionable Unauthorized Domain Diagnostic Card */}
          {showDomainCard && (
            <div className="mt-5 p-4 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs space-y-3">
              <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <div>
                  <div className="font-semibold text-sm">
                    {errorDetails?.isUnauthorizedDomain
                      ? errorDetails.title
                      : isPreviewHost
                        ? 'Vercel preview hostname not authorized'
                        : 'This domain is not authorized for sign-in'}
                  </div>
                  <p className="mt-1 text-amber-800 dark:text-amber-200/90 leading-relaxed">
                    {errorDetails?.isUnauthorizedDomain
                      ? errorDetails.message
                      : isPreviewHost
                        ? `Preview deployment "${activeHost}" is not yet in the Authorized domains list for project "${firebaseMeta.projectId}". Your canonical production domain "${CANONICAL_PRODUCTION_DOMAIN}" is already authorized.`
                        : `Firebase Authentication cannot complete sign-in from "${activeHost}" because this hostname is not in the Authorized domains list for project "${firebaseMeta.projectId}".`}
                  </p>
                </div>
              </div>

              <div className="rounded bg-white/70 dark:bg-slate-950/60 border border-amber-500/25 p-2.5 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Current hostname:</span>
                  <span className="font-mono font-medium text-slate-900 dark:text-slate-100 break-all text-right">
                    {activeHost || 'unavailable'}
                  </span>
                </div>
                {isPreviewHost && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Canonical production:</span>
                    <a
                      href={CANONICAL_PRODUCTION_URL}
                      className="font-mono font-medium text-indigo-600 dark:text-indigo-400 hover:underline break-all text-right"
                    >
                      {CANONICAL_PRODUCTION_DOMAIN}
                    </a>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Firebase project:</span>
                  <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                    {firebaseMeta.projectId}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Auth domain:</span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {firebaseMeta.authDomain}
                  </span>
                </div>
              </div>

              <ol className="list-decimal pl-4 space-y-1 text-amber-900 dark:text-amber-200/90 text-[11px] leading-relaxed">
                {isPreviewHost && (
                  <li>
                    Use the authorized production site at{' '}
                    <a href={CANONICAL_PRODUCTION_URL} className="font-medium underline underline-offset-2">
                      {CANONICAL_PRODUCTION_URL}
                    </a>{' '}
                    for immediate sign-in.
                  </li>
                )}
                <li>
                  To authorize this exact {isPreviewHost ? 'preview ' : ''}hostname, open Firebase Console → Authentication → Settings → Authorized domains.
                </li>
                <li>Click <strong>Add domain</strong> and paste <span className="font-mono font-medium">{activeHost}</span>.</li>
                <li>Save changes, then click <strong>Re-check domain</strong> below.</li>
              </ol>

              {domainCheck && domainCheck.authorizedDomains.length > 0 && (
                <div className="pt-1 border-t border-amber-500/20">
                  <div className="text-[11px] font-medium text-amber-900 dark:text-amber-300 mb-1">
                    Currently authorized domains ({domainCheck.authorizedDomains.length}):
                  </div>
                  <ul className="space-y-0.5 max-h-24 overflow-y-auto font-mono text-[10px] text-slate-700 dark:text-slate-300">
                    {domainCheck.authorizedDomains.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleCopyHostname()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-amber-600/40 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-amber-50 dark:hover:bg-slate-800 font-medium"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied hostname' : 'Copy hostname'}
                </button>
                <a
                  href={firebaseMeta.authConsoleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-indigo-500/40 bg-indigo-600 text-white hover:bg-indigo-500 font-medium"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Firebase Console
                </a>
                <button
                  type="button"
                  onClick={() => void runDomainCheck()}
                  disabled={checkingDomain}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingDomain ? 'animate-spin' : ''}`} />
                  Re-check domain
                </button>
              </div>
            </div>
          )}

          {/* Success / Verification Notice */}
          {notice && (
            <div className="mt-5 p-3.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              <p className="leading-relaxed">{notice}</p>
            </div>
          )}

          {/* Non-domain Auth Error Banner */}
          {errorDetails && !errorDetails.isUnauthorizedDomain && (
            <div className="mt-5 p-3.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-800 dark:text-rose-200 space-y-1.5">
              <div className="font-semibold">{errorDetails.title}</div>
              <p className="leading-relaxed">{errorDetails.message}</p>
              {errorDetails.action && (
                <p className="text-[11px] opacity-90">{errorDetails.action}</p>
              )}
              {errorDetails.code === 'auth/operation-not-allowed' && (
                <a
                  href={signInMethodUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium underline underline-offset-2 text-rose-900 dark:text-rose-100"
                >
                  Open Sign-in method settings
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <div className="text-[10px] font-mono opacity-75">Code: {errorDetails.code}</div>
            </div>
          )}

          {mode === 'google' ? (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="mt-6 w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors disabled:opacity-60"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {loading
                  ? 'Signing in...'
                  : errorDetails
                    ? 'Retry authentication'
                    : 'Continue with Google'}
              </span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>
          ) : (
            <form onSubmit={handleEmailSubmit} noValidate className="mt-5 space-y-3.5">
              {(mode === 'email_signin' || mode === 'register') && providerStatus?.enabled === false && (
                <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-900 dark:text-amber-200 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <p className="leading-relaxed">
                      <strong>Email/Password is currently disabled</strong> in Firebase project{' '}
                      <span className="font-mono">{firebaseMeta.projectId}</span>. Enable it under Sign-in method in Firebase Console to use email login or registration.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={signInMethodUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                    >
                      Enable in Console
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={() => void runProviderCheck()}
                      disabled={checkingProvider}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-600/40 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-amber-50 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingProvider ? 'animate-spin' : ''}`} />
                      Re-check provider
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('google')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                    >
                      Use Google instead
                    </button>
                  </div>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-display-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Full name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101624] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email address
                </label>
                <input
                  id="auth-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  required
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (
                      errorDetails?.code === 'auth/invalid-email' ||
                      errorDetails?.code === 'auth/missing-email'
                    ) {
                      setErrorDetails(null);
                    }
                  }}
                  onBlur={() => setEmail((prev) => normalizeEmailInput(prev))}
                  placeholder="founder@company.com"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101624] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                />
              </div>

              {mode !== 'reset' && (
                <div>
                  <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={mode === 'register' ? 6 : undefined}
                      autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={mode === 'register' ? 'At least 6 characters' : 'Enter password'}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101624] pl-3 pr-10 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-confirm-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Confirm password
                  </label>
                  <input
                    id="auth-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101624] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors disabled:opacity-60"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                <span>
                  {loading
                    ? 'Please wait...'
                    : mode === 'email_signin'
                      ? 'Sign in with email'
                      : mode === 'register'
                        ? 'Create founder account'
                        : 'Send reset link'}
                </span>
              </button>

              {mode === 'email_signin' && (
                <button
                  type="button"
                  onClick={() => switchMode('reset')}
                  className="w-full text-center text-xs text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400"
                >
                  Forgot password?
                </button>
              )}

              {(mode === 'email_signin' || mode === 'register') && providerStatus?.enabled === true && (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                  Email/Password provider is enabled for this project.
                </p>
              )}
              {(mode === 'email_signin' || mode === 'register') && providerStatus?.enabled !== false && providerStatus?.enabled !== true && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Email/Password requires enabling the provider in Firebase Console → Authentication → Sign-in method.
                </p>
              )}
            </form>
          )}

          <div className="mt-7 pt-6 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-indigo-500 mt-0.5" />
              <span>
                Every autonomous workflow honors founder authority. Spending, strategic pivots, and external outreach require explicit approval.
              </span>
            </div>
            {domainCheck && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
                <span>
                  Project <span className="font-mono">{firebaseMeta.projectId}</span>
                </span>
                <span
                  className={
                    domainCheck.authorized === true
                      ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                      : domainCheck.authorized === false
                        ? 'text-amber-600 dark:text-amber-400 font-medium'
                        : 'text-slate-500'
                  }
                >
                  {domainCheck.authorized === true
                    ? 'Domain authorized'
                    : domainCheck.authorized === false
                      ? 'Domain needs authorization'
                      : 'Domain status unknown'}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
