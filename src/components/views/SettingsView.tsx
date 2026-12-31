import React, { useState } from 'react';
import { Link2, LogOut, Moon, Pause, Play, Plus, RefreshCw, ShieldCheck, Sun } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToSupabaseClient } from '../../lib/apiClient.ts';
import {
  linkEmailAccount,
  linkGoogleAccount,
  signInWithExistingAccount,
  signOutSession,
} from '../../lib/supabase.ts';
import { setCompanyWorkflowStatus } from '../../lib/supabase/index.ts';
import type { Company, UserProfile } from '../../types.ts';
import { FieldLabel, PageHeader, PrimaryButton, SecondaryButton, inputClassName } from '../ui.tsx';

export function SettingsView({
  company,
  user,
  theme,
  onToggleTheme,
  onCompanyChange,
  onNewCompany,
}: {
  company: Company;
  user: UserProfile | null;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onCompanyChange: (c: Company) => void;
  onNewCompany: () => void;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [linkEmail, setLinkEmail] = useState('');
  const [linkPassword, setLinkPassword] = useState('');
  const [linkName, setLinkName] = useState(user?.isAnonymous ? '' : user?.displayName || '');
  const [recoveryMode, setRecoveryMode] = useState<'link' | 'signin'>('link');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const toggleWorkflow = async () => {
    const next = company.workflowStatus === 'active' ? 'paused' : 'active';
    try {
      const res = await apiJsonRequest<{ company: Company }>(`/api/companies/${company.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ workflowStatus: next }),
      });
      if (res.data?.company) onCompanyChange(res.data.company);
    } catch (err) {
      if (shouldFallbackToSupabaseClient(err)) {
        const sbId = company.supabaseId;
        if (sbId) {
          await setCompanyWorkflowStatus(sbId, next);
          onCompanyChange({ ...company, workflowStatus: next });
        }
      } else {
        setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to update workflow status.' });
      }
    }
  };

  const handleAccountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      if (recoveryMode === 'link') {
        const res = await linkEmailAccount(linkEmail, linkPassword, linkName);
        setNotice({ kind: 'ok', text: res.message });
        setLinkPassword('');
      } else {
        await signInWithExistingAccount(linkEmail, linkPassword);
        setNotice({ kind: 'ok', text: 'Signed into your existing account. Reloading workspace...' });
        setTimeout(() => window.location.reload(), 600);
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Account update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLink = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await linkGoogleAccount();
      setNotice({ kind: 'ok', text: 'Redirecting to link your Google account...' });
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Google account linking failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8 max-w-3xl">
      <PageHeader
        title="Settings"
        description="Workspace appearance, governance controls, company portfolio, and optional account linking."
      />

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800">
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Appearance</h3>
            <p className="text-xs text-slate-500 mt-0.5">Switch between dark corporate slate and light enterprise mode.</p>
          </div>
          <SecondaryButton onClick={onToggleTheme}>
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            {theme === 'dark' ? 'Switch to light' : 'Switch to dark'}
          </SecondaryButton>
        </div>

        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Autonomous workflow execution</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Currently <span className="font-medium">{company.workflowStatus}</span>. Pausing halts all AI agent execution across every department.
            </p>
          </div>
          <SecondaryButton onClick={toggleWorkflow}>
            {company.workflowStatus === 'active' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {company.workflowStatus === 'active' ? 'Pause workflows' : 'Resume workflows'}
          </SecondaryButton>
        </div>

        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Create another company</h3>
            <p className="text-xs text-slate-500 mt-0.5">Provision an isolated organization with its own departments and memory.</p>
          </div>
          <PrimaryButton onClick={onNewCompany}>
            <Plus className="w-3.5 h-3.5" />
            New company
          </PrimaryButton>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-indigo-500" />
                {user?.isAnonymous ? 'Guest Workspace Session' : 'Linked Founder Account'}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                {user?.isAnonymous
                  ? 'You are using an automatic persistent Supabase anonymous session. Your companies are saved automatically in this browser. Optionally link an email or Google account below for permanent cross-device access.'
                  : `${user?.displayName || 'Founder'}${user?.email ? ` · ${user.email}` : ''}`}
              </p>
            </div>
            <div className="shrink-0">
              {!confirmReset ? (
                <SecondaryButton onClick={() => setConfirmReset(true)}>
                  <LogOut className="w-3.5 h-3.5" />
                  {user?.isAnonymous ? 'New guest session' : 'Sign out'}
                </SecondaryButton>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void signOutSession()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Confirm
                  </button>
                  <SecondaryButton onClick={() => setConfirmReset(false)}>
                    Cancel
                  </SecondaryButton>
                </div>
              )}
            </div>
          </div>

          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F1A]/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-indigo-500" />
                Optional Account Linking & Recovery
              </div>
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRecoveryMode('link')}
                  className={`px-2 py-1 rounded ${
                    recoveryMode === 'link'
                      ? 'bg-indigo-600 text-white font-medium'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Link this workspace
                </button>
                <button
                  type="button"
                  onClick={() => setRecoveryMode('signin')}
                  className={`px-2 py-1 rounded ${
                    recoveryMode === 'signin'
                      ? 'bg-indigo-600 text-white font-medium'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Recover existing account
                </button>
              </div>
            </div>

            <form onSubmit={handleAccountSubmit} className="space-y-3">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <FieldLabel>Email address</FieldLabel>
                  <input
                    type="email"
                    required
                    value={linkEmail}
                    onChange={(e) => setLinkEmail(e.target.value)}
                    placeholder="founder@company.com"
                    className={inputClassName}
                  />
                </div>
                <div>
                  <FieldLabel>Password</FieldLabel>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={linkPassword}
                    onChange={(e) => setLinkPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className={inputClassName}
                  />
                </div>
              </div>
              {recoveryMode === 'link' && (
                <div>
                  <FieldLabel>Display name (optional)</FieldLabel>
                  <input
                    type="text"
                    value={linkName}
                    onChange={(e) => setLinkName(e.target.value)}
                    placeholder="Your name"
                    className={inputClassName}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <PrimaryButton type="submit" disabled={busy}>
                  {busy
                    ? 'Saving...'
                    : recoveryMode === 'link'
                      ? 'Link email to preserve companies'
                      : 'Sign in to recover workspace'}
                </PrimaryButton>
                {recoveryMode === 'link' && (
                  <SecondaryButton type="button" disabled={busy} onClick={() => void handleGoogleLink()}>
                    Link Google account
                  </SecondaryButton>
                )}
              </div>
            </form>
          </div>

          {notice && (
            <p
              className={`text-xs ${
                notice.kind === 'ok'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {notice.text}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
