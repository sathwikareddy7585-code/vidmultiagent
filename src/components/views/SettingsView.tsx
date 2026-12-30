import { useState } from 'react';
import { LogOut, Moon, Pause, Play, Plus, ShieldCheck, Sun } from 'lucide-react';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { auth, firebaseMeta, logOut, reauthenticateWithGoogle } from '../../lib/firebase.ts';
import { mapFirebaseAuthError } from '../../lib/firebaseAuthErrors.ts';
import { setCompanyWorkflowStatus } from '../../lib/firestore/index.ts';
import type { Company, UserProfile } from '../../types.ts';
import { PageHeader, PrimaryButton, SecondaryButton } from '../ui.tsx';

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
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const [reauthNotice, setReauthNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const hasGoogleProvider = Boolean(
    auth.currentUser?.providerData.some((p) => p.providerId === 'google.com'),
  );

  const toggleWorkflow = async () => {
    const next = company.workflowStatus === 'active' ? 'paused' : 'active';
    try {
      const res = await apiJsonRequest<{ company: Company }>(`/api/companies/${company.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ workflowStatus: next }),
      });
      if (res.data?.company) onCompanyChange(res.data.company);
    } catch (err) {
      if (shouldFallbackToFirestoreClient(err)) {
        const fsId = (company as Company & { firestoreId?: string }).firestoreId;
        if (fsId) {
          await setCompanyWorkflowStatus(fsId, next);
          onCompanyChange({ ...company, workflowStatus: next });
        }
      } else {
        setReauthNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Unable to update workflow status.' });
      }
    }
  };

  const handleReauth = async () => {
    setReauthBusy(true);
    setReauthNotice(null);
    try {
      await reauthenticateWithGoogle();
      setReauthNotice({ kind: 'ok', text: 'Identity re-verified with Google.' });
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, firebaseMeta.projectId);
      setReauthNotice({ kind: 'err', text: `${mapped.title}: ${mapped.message}` });
    } finally {
      setReauthBusy(false);
    }
  };

  return (
    <div className="space-y-8 max-w-3xl">
      <PageHeader
        title="Settings"
        description="Workspace appearance, governance controls, company portfolio, and founder session."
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

        <div className="p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Founder account</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {user ? `${user.displayName} · ${user.email}` : 'Signed in'}
                {auth.currentUser
                  ? ` · ${auth.currentUser.emailVerified ? 'Email verified' : 'Email unverified'}`
                  : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {hasGoogleProvider && (
                <SecondaryButton onClick={() => void handleReauth()} disabled={reauthBusy}>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {reauthBusy ? 'Verifying...' : 'Re-verify identity'}
                </SecondaryButton>
              )}
              {!confirmSignOut ? (
                <SecondaryButton onClick={() => setConfirmSignOut(true)}>
                  <LogOut className="w-3.5 h-3.5" />
                  Sign out
                </SecondaryButton>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void logOut()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Confirm sign out
                  </button>
                  <SecondaryButton onClick={() => setConfirmSignOut(false)}>
                    Cancel
                  </SecondaryButton>
                </div>
              )}
            </div>
          </div>
          {reauthNotice && (
            <p
              className={`text-xs ${
                reauthNotice.kind === 'ok'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {reauthNotice.text}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
