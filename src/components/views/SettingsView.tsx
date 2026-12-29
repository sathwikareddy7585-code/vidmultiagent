import { LogOut, Moon, Pause, Play, Plus, Sun } from 'lucide-react';
import { authFetch, logOut } from '../../lib/firebase.ts';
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
  const toggleWorkflow = async () => {
    const next = company.workflowStatus === 'active' ? 'paused' : 'active';
    const res = await authFetch(`/api/companies/${company.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ workflowStatus: next }),
    });
    const json = await res.json();
    if (res.ok) onCompanyChange(json.company);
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

        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Founder account</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {user ? `${user.displayName} · ${user.email}` : 'Signed in'}
            </p>
          </div>
          <SecondaryButton onClick={() => void logOut()}>
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </SecondaryButton>
        </div>
      </div>
    </div>
  );
}
