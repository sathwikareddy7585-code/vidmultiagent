import { useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';

export function AuthLanding() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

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
            <span>PostgreSQL Persistence</span>
            <span aria-hidden="true">·</span>
            <span>Founder Approval Gates</span>
          </div>
        </div>
      </div>

      {/* Right Sign-In Column */}
      <div className="lg:col-span-5 flex flex-col justify-center px-8 py-16 sm:px-14">
        <div className="w-full max-w-sm mx-auto">
          <div className="lg:hidden mb-8">
            <span className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
              AutoCompany
            </span>
          </div>

          <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Founder Workspace Sign In
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Sign in with your Google account to create companies, convene AI board meetings, and review approval requests.
          </p>

          {error && (
            <div className="mt-5 p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleSignIn}
            disabled={loading}
            className="mt-7 w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors disabled:opacity-60"
          >
            <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-indigo-500 mt-0.5" />
              <span>
                Every autonomous workflow honors founder authority. Spending, strategic pivots, and external outreach require explicit approval.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
