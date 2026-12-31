import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  CheckCircle2,
  CheckSquare,
  Code2,
  Database,
  DollarSign,
  FolderKanban,
  GitBranch,
  HeadphonesIcon,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageSquare,
  Moon,
  Network,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Sun,
  TrendingUp,
  UserCheck,
  Users,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import {
  ensureAnonymousSession,
  getSupabaseClient,
  initializeSupabaseRuntime,
  type SupabaseStartupReport,
} from './lib/supabase.ts';
import {
  ensureUserProfile,
  listOwnedCompanies,
  mapSbCompanyToCompany,
  subscribeOwnedCompanies,
} from './lib/supabase/index.ts';
import type { Company, UserProfile, ViewKey } from './types.ts';
import { CompanyOnboarding } from './components/CompanyOnboarding.tsx';
import { OverviewView } from './components/views/OverviewView.tsx';
import { ActivationView } from './components/views/ActivationView.tsx';
import { MyCompanyView } from './components/views/MyCompanyView.tsx';
import { OrgChartView } from './components/views/OrgChartView.tsx';
import { DepartmentsView } from './components/views/DepartmentsView.tsx';
import { EmployeesView } from './components/views/EmployeesView.tsx';
import { MeetingsView } from './components/views/MeetingsView.tsx';
import { CommunicationsView } from './components/views/CommunicationsView.tsx';
import { TasksView } from './components/views/TasksView.tsx';
import { ProjectsView } from './components/views/ProjectsView.tsx';
import { ProductDevView } from './components/views/ProductDevView.tsx';
import { SalesCrmView } from './components/views/SalesCrmView.tsx';
import { MarketingView } from './components/views/MarketingView.tsx';
import { HrView } from './components/views/HrView.tsx';
import { FinanceView } from './components/views/FinanceView.tsx';
import { SupportView } from './components/views/SupportView.tsx';
import { ReportsView } from './components/views/ReportsView.tsx';
import { ActivityLogsView } from './components/views/ActivityLogsView.tsx';
import { InfraSetupView } from './components/views/InfraSetupView.tsx';
import { SettingsView } from './components/views/SettingsView.tsx';

const NAV_ITEMS: Array<{ key: ViewKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'activation', label: 'AI Activation', icon: GitBranch },
  { key: 'company', label: 'My Company', icon: Building2 },
  { key: 'org_chart', label: 'Organization Chart', icon: Network },
  { key: 'departments', label: 'Departments', icon: FolderKanban },
  { key: 'employees', label: 'AI Employees', icon: Users },
  { key: 'meetings', label: 'Meetings', icon: Video },
  { key: 'communications', label: 'Communication Center', icon: MessageSquare },
  { key: 'tasks', label: 'Tasks', icon: CheckSquare },
  { key: 'projects', label: 'Projects', icon: FolderKanban },
  { key: 'product_dev', label: 'Product Development', icon: Code2 },
  { key: 'sales', label: 'Sales CRM', icon: TrendingUp },
  { key: 'marketing', label: 'Marketing', icon: Megaphone },
  { key: 'hr', label: 'Human Resources', icon: UserCheck },
  { key: 'finance', label: 'Finance', icon: DollarSign },
  { key: 'support', label: 'Customer Support', icon: HeadphonesIcon },
  { key: 'reports', label: 'Company Reports', icon: BarChart3 },
  { key: 'logs', label: 'Activity Logs', icon: Activity },
  { key: 'infra_setup', label: 'Supabase Readiness', icon: Server },
  { key: 'settings', label: 'Settings', icon: Settings },
];

function userToProfile(u: { id: string; email?: string; user_metadata?: Record<string, unknown>; is_anonymous?: boolean }): UserProfile {
  const meta = u.user_metadata ?? {};
  const isAnon = Boolean(u.is_anonymous);
  const rawName =
    (typeof meta['display_name'] === 'string' && meta['display_name'].trim()) ||
    (typeof meta['full_name'] === 'string' && meta['full_name'].trim()) ||
    (typeof meta['name'] === 'string' && meta['name'].trim()) ||
    (u.email ? u.email.split('@')[0] : isAnon ? 'Guest Founder' : 'Founder');
  return {
    id: 0,
    uid: u.id,
    email: u.email || '',
    displayName: rawName,
    role: 'founder',
    isAnonymous: isAnon,
  };
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<number | null>(null);
  const [loadingCompanies, setLoadingCompanies] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [startupReport, setStartupReport] = useState<SupabaseStartupReport | null>(null);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [view, setView] = useState<ViewKey>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [refreshKey, setRefreshKey] = useState(0);
  const activeCompanyUnsubRef = useRef<(() => void) | null>(null);
  const authListenerUnsubRef = useRef<(() => void) | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const loadWorkspace = async (sessionUser: {
    id: string;
    email?: string;
    user_metadata?: Record<string, unknown>;
    is_anonymous?: boolean;
  }) => {
    if (cancelledRef.current) return;
    const client = getSupabaseClient();
    setUser(userToProfile(sessionUser));
    setLoadingCompanies(true);
    setSessionError(null);
    try {
      const { data: authData } = await client.auth.getUser();
      if (authData.user) {
        void ensureUserProfile(authData.user).catch((err) =>
          console.warn('[supabase] Profile sync skipped:', err instanceof Error ? err.message : err),
        );
      }

      const sbCompanies = await listOwnedCompanies(25);
      if (cancelledRef.current) return;
      const mapped = sbCompanies.map(mapSbCompanyToCompany);
      setCompanies(mapped);
      if (mapped.length > 0) {
        setActiveCompanyId((prev) =>
          prev && mapped.some((c) => c.id === prev) ? prev : mapped[0].id,
        );
        setShowOnboarding(false);
      } else {
        setActiveCompanyId(null);
        setShowOnboarding(true);
      }

      activeCompanyUnsubRef.current?.();
      activeCompanyUnsubRef.current = subscribeOwnedCompanies(
        (updatedRows) => {
          if (cancelledRef.current) return;
          const nextList = updatedRows.map(mapSbCompanyToCompany);
          setCompanies(nextList);
          if (nextList.length > 0) {
            setActiveCompanyId((prev) =>
              prev && nextList.some((c) => c.id === prev) ? prev : nextList[0].id,
            );
          }
          setRefreshKey((k) => k + 1);
        },
        25,
      );
    } catch (err) {
      if (!cancelledRef.current) {
        setSessionError(
          err instanceof Error
            ? err.message
            : 'Unable to load your Supabase workspace. Confirm SQL migrations and Anonymous Sign-Ins are enabled.',
        );
      }
    } finally {
      if (!cancelledRef.current) {
        setLoadingCompanies(false);
        setAuthReady(true);
      }
    }
  };

  const runBootstrap = async (forceRefresh = false) => {
    if (forceRefresh) {
      setRetryingConnection(true);
    } else {
      setAuthReady(false);
    }
    setSessionError(null);
    try {
      const report = await initializeSupabaseRuntime({ forceRefresh });
      if (cancelledRef.current) return;
      setStartupReport(report);

      if (!report.ready || !report.session) {
        setSessionError(report.primaryError || 'Unable to verify Supabase connection.');
        setAuthReady(true);
        setLoadingCompanies(false);
        return;
      }

      // Bind auth state listener once Supabase client is verified & active
      authListenerUnsubRef.current?.();
      const client = getSupabaseClient();
      const { data: sub } = client.auth.onAuthStateChange((event, session) => {
        if (cancelledRef.current) return;
        if (event === 'SIGNED_OUT') {
          activeCompanyUnsubRef.current?.();
          activeCompanyUnsubRef.current = null;
          setUser(null);
          setCompanies([]);
          setActiveCompanyId(null);
          void ensureAnonymousSession()
            .then((fresh) => loadWorkspace(fresh.user))
            .catch((err) => {
              if (!cancelledRef.current) {
                setSessionError(err instanceof Error ? err.message : 'Unable to start guest session.');
              }
            });
        } else if (session?.user && (event === 'USER_UPDATED' || event === 'SIGNED_IN')) {
          setUser(userToProfile(session.user));
        }
      });
      authListenerUnsubRef.current = () => sub.subscription.unsubscribe();

      await loadWorkspace(report.session.user);
    } catch (err) {
      if (!cancelledRef.current) {
        setSessionError(
          err instanceof Error
            ? err.message
            : 'Failed to establish a persistent Supabase anonymous session.',
        );
        setAuthReady(true);
        setLoadingCompanies(false);
      }
    } finally {
      if (!cancelledRef.current) {
        setRetryingConnection(false);
      }
    }
  };

  useEffect(() => {
    cancelledRef.current = false;
    void runBootstrap(false);
    return () => {
      cancelledRef.current = true;
      authListenerUnsubRef.current?.();
      authListenerUnsubRef.current = null;
      activeCompanyUnsubRef.current?.();
      activeCompanyUnsubRef.current = null;
    };
  }, []);

  const activeCompany = companies.find((c) => c.id === activeCompanyId) ?? null;

  const handleCompanyCreated = (created: Company) => {
    setCompanies((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
    setActiveCompanyId(created.id);
    setShowOnboarding(false);
    setView('overview');
  };

  const handleCompanyUpdate = (updated: Company) => {
    setCompanies((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  if (!authReady || loadingCompanies) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F1A] text-slate-500 text-sm">
        Opening AutoCompany workspace...
      </div>
    );
  }

  if (sessionError || (startupReport && !startupReport.ready)) {
    const failedChecks = startupReport?.checks ?? [];
    const primaryReason =
      sessionError || startupReport?.primaryError || 'Unable to connect to Supabase.';
    const hasConfigFailure = startupReport ? !startupReport.configured : false;

    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F1A] px-6 py-10 text-slate-900 dark:text-slate-100">
        <div className="max-w-lg w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#101624] p-7 space-y-5">
          <div className="flex items-center gap-2.5 text-indigo-600 dark:text-indigo-400">
            <Database className="w-5 h-5" />
            <span className="font-display text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
              AutoCompany
            </span>
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold">
              {hasConfigFailure ? 'Connect Supabase to launch your workspace' : 'Supabase connection issue'}
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              AutoCompany opens directly with a persistent guest session backed by Supabase PostgreSQL and Row Level Security. Resolve the check(s) below and retry.
            </p>
          </div>

          <div className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-900 dark:text-rose-200 space-y-1">
            <div className="font-semibold">Latest failure reason</div>
            <div className="leading-relaxed break-words">{primaryReason}</div>
          </div>

          {failedChecks.length > 0 && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
              {failedChecks.map((check) => (
                <div key={check.key} className="px-3.5 py-2.5 flex items-start gap-2.5 text-xs">
                  {check.status === 'ready' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  ) : check.status === 'warning' ? (
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">{check.label}</span>
                      {check.code && (
                        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {check.code}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed break-words">
                      {check.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}

          <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            <li>Run <code className="font-mono">supabase/migrations/0001_initial_schema.sql</code> and <code className="font-mono">0002_realtime_and_worker.sql</code> in the Supabase SQL Editor.</li>
            <li>Enable <strong>Anonymous Sign-Ins</strong> under Authentication → Providers → Anonymous.</li>
            <li>Configure <code className="font-mono">VITE_SUPABASE_URL</code> and <code className="font-mono">VITE_SUPABASE_PUBLISHABLE_KEY</code> (public Publishable/anon key only — never a secret key).</li>
            <li>Click <strong>Retry connection</strong> to re-verify live connectivity, guest auth, and schema tables.</li>
          </ol>

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void runBootstrap(true)}
                disabled={retryingConnection}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-medium"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                {retryingConnection ? 'Checking connection...' : 'Retry connection'}
              </button>
              <button
                type="button"
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                className="px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {theme === 'dark' ? 'Light mode' : 'Dark mode'}
              </button>
            </div>
            {startupReport?.checkedAt && (
              <span className="text-[10px] text-slate-400">
                Checked {new Date(startupReport.checkedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (showOnboarding || !activeCompany) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F1A] text-slate-900 dark:text-slate-100">
        <header className="h-14 px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="font-display text-base font-semibold tracking-tight">AutoCompany</span>
          <div className="flex items-center gap-2">
            {user && (
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400">
                {user.isAnonymous ? 'Guest session' : user.displayName}
              </span>
            )}
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="p-2 rounded text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>
        <CompanyOnboarding
          onCreated={handleCompanyCreated}
          onCancel={companies.length > 0 ? () => setShowOnboarding(false) : undefined}
        />
      </div>
    );
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.key === view)?.label ?? 'Overview';

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800/80 shrink-0">
        <span className="font-display text-base font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
          AutoCompany
        </span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden p-1.5 rounded text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Company Switcher */}
      <div className="px-3 py-3 border-b border-slate-200 dark:border-slate-800/80 shrink-0">
        <select
          value={activeCompany.id}
          onChange={(e) => setActiveCompanyId(Number(e.target.value))}
          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F1A] px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
          aria-label="Select company"
        >
          {companies.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-0.5">
        {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
          const active = view === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setView(key);
                setMobileNavOpen(false);
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-indigo-600/15 text-indigo-700 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom quick action */}
      <div className="p-3 border-t border-slate-200 dark:border-slate-800/80 shrink-0">
        <button
          type="button"
          onClick={() => setShowOnboarding(true)}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New company</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0B0F1A] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 border-r border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0D1320] sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white dark:bg-[#0D1320] border-r border-slate-200 dark:border-slate-800 h-full">
            {renderSidebarContent()}
          </div>
          <div className="flex-1 bg-slate-950/60" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800/80 bg-white/90 dark:bg-[#0D1320]/90 backdrop-blur-xs sticky top-0 z-30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="font-medium text-slate-900 dark:text-slate-100">{activeCompany.name}</span>
              <span className="mx-2">/</span>
              <span>{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="p-2 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            {user && (
              <button
                type="button"
                onClick={() => setView('settings')}
                className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 max-w-[160px] truncate"
                title={user.isAnonymous ? 'Guest session — link an account in Settings' : user.email}
              >
                {user.displayName}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-8 max-w-[1360px] w-full mx-auto">
          {view === 'overview' && (
            <OverviewView
              company={activeCompany}
              onCompanyChange={handleCompanyUpdate}
              onNavigate={setView}
              refreshKey={refreshKey}
            />
          )}
          {view === 'activation' && (
            <ActivationView
              company={activeCompany}
              refreshKey={refreshKey}
              onNavigate={setView}
            />
          )}
          {view === 'company' && (
            <MyCompanyView company={activeCompany} onCompanyChange={handleCompanyUpdate} />
          )}
          {view === 'org_chart' && <OrgChartView company={activeCompany} refreshKey={refreshKey} />}
          {view === 'departments' && <DepartmentsView company={activeCompany} />}
          {view === 'employees' && <EmployeesView company={activeCompany} />}
          {view === 'meetings' && <MeetingsView company={activeCompany} refreshKey={refreshKey} />}
          {view === 'communications' && <CommunicationsView company={activeCompany} refreshKey={refreshKey} />}
          {view === 'tasks' && <TasksView company={activeCompany} refreshKey={refreshKey} />}
          {view === 'projects' && <ProjectsView company={activeCompany} />}
          {view === 'product_dev' && <ProductDevView company={activeCompany} refreshKey={refreshKey} />}
          {view === 'sales' && <SalesCrmView company={activeCompany} />}
          {view === 'marketing' && <MarketingView company={activeCompany} />}
          {view === 'hr' && <HrView company={activeCompany} />}
          {view === 'finance' && <FinanceView company={activeCompany} />}
          {view === 'support' && <SupportView company={activeCompany} />}
          {view === 'reports' && <ReportsView company={activeCompany} />}
          {view === 'logs' && <ActivityLogsView company={activeCompany} />}
          {view === 'infra_setup' && <InfraSetupView activeCompany={activeCompany} />}
          {view === 'settings' && (
            <SettingsView
              company={activeCompany}
              user={user}
              theme={theme}
              onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              onCompanyChange={handleCompanyUpdate}
              onNewCompany={() => setShowOnboarding(true)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
