import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Building2,
  CheckSquare,
  Code2,
  DollarSign,
  FolderKanban,
  GitBranch,
  HeadphonesIcon,
  LayoutDashboard,
  MailCheck,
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
} from 'lucide-react';
import { auth, authFetch, getAuthToken, logOut, sendVerification } from './lib/firebase.ts';
import { ensureUserProfile } from './lib/firestore/index.ts';
import type { Company, UserProfile, ViewKey } from './types.ts';
import { AuthLanding } from './components/AuthLanding.tsx';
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
  { key: 'infra_setup', label: 'Native Readiness', icon: Server },
  { key: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<number | null>(null);
  const [loadingCompanies, setLoadingCompanies] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [view, setView] = useState<ViewKey>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [refreshKey, setRefreshKey] = useState(0);
  const [emailVerified, setEmailVerified] = useState(true);
  const [verificationMsg, setVerificationMsg] = useState<string | null>(null);
  const [verificationBusy, setVerificationBusy] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        setSignedIn(true);
        setEmailVerified(Boolean(fbUser.emailVerified));
        setVerificationMsg(null);
        setLoadingCompanies(true);
        setSessionError(null);
        try {
          if (fbUser.emailVerified) {
            void ensureUserProfile(fbUser).catch((err) =>
              console.warn('Firestore profile sync skipped:', err instanceof Error ? err.message : err),
            );
          }
          const [meRes, compRes] = await Promise.all([
            authFetch('/api/auth/me'),
            authFetch('/api/companies'),
          ]);

          if (meRes.status === 404 || compRes.status === 404) {
            const verifyRes = await authFetch('/api/auth/verify');
            if (!verifyRes.ok) {
              setSessionError('Unable to verify your Firebase ID token on the server. Please sign in again.');
              return;
            }
            const verified = (await verifyRes.json().catch(() => ({}))) as {
              uid?: string;
              email?: string | null;
              name?: string | null;
            };
            setUser({
              id: 0,
              uid: verified.uid || fbUser.uid,
              email: verified.email || fbUser.email || '',
              displayName: verified.name || fbUser.displayName || fbUser.email?.split('@')[0] || 'Founder',
              role: 'founder',
            });
            setCompanies([]);
            setActiveCompanyId(null);
            setShowOnboarding(true);
            return;
          }

          const [meJson, compJson] = await Promise.all([
            meRes.json().catch(() => ({})),
            compRes.json().catch(() => ({})),
          ]);
          if (!meRes.ok || !compRes.ok) {
            const msg =
              (!meRes.ok ? meJson?.error : compJson?.error) ||
              'Unable to verify your workspace session. Please retry or sign in again.';
            setSessionError(String(msg));
            return;
          }
          setUser(meJson.user);
          const list: Company[] = compJson.companies ?? [];
          setCompanies(list);
          if (list.length > 0) {
            setActiveCompanyId(list[0].id);
            setShowOnboarding(false);
          } else {
            setShowOnboarding(true);
          }
        } catch (err) {
          console.error('Failed initial load:', err);
          setSessionError(
            err instanceof Error
              ? err.message
              : 'Unable to load your workspace. Please retry or sign in again.',
          );
        } finally {
          setLoadingCompanies(false);
        }
      } else {
        setSignedIn(false);
        setEmailVerified(true);
        setVerificationMsg(null);
        setUser(null);
        setCompanies([]);
        setActiveCompanyId(null);
        setSessionError(null);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Authenticated WebSocket room subscription (local Express dev only; Vercel uses Firestore onSnapshot)
  useEffect(() => {
    const wsEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_LOCAL_WS === 'true';
    if (!wsEnabled || !signedIn || !activeCompanyId) return;
    let closed = false;

    const connect = async () => {
      try {
        const token = await getAuthToken();
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
        wsRef.current = ws;

        ws.onopen = () => {
          ws.send(JSON.stringify({ type: 'subscribe', token, companyId: activeCompanyId }));
        };

        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(String(evt.data));
            if (msg.type === 'event') {
              setRefreshKey((k) => k + 1);
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onclose = () => {
          if (!closed) {
            wsRef.current = null;
          }
        };
      } catch {
        // silent reconnect avoided to prevent spam
      }
    };

    void connect();
    return () => {
      closed = true;
      wsRef.current?.close();
    };
  }, [signedIn, activeCompanyId]);

  const activeCompany = companies.find((c) => c.id === activeCompanyId) ?? null;

  const handleCompanyCreated = (created: Company) => {
    setCompanies((prev) => [created, ...prev]);
    setActiveCompanyId(created.id);
    setShowOnboarding(false);
    setView('overview');
  };

  const handleCompanyUpdate = (updated: Company) => {
    setCompanies((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const handleSendVerification = async () => {
    setVerificationBusy(true);
    setVerificationMsg(null);
    try {
      await sendVerification();
      setVerificationMsg('Verification email sent. Check your inbox, then click Refresh status.');
    } catch (err) {
      setVerificationMsg(err instanceof Error ? err.message : 'Unable to send verification email right now.');
    } finally {
      setVerificationBusy(false);
    }
  };

  const handleRefreshVerification = async () => {
    if (!auth.currentUser) return;
    setVerificationBusy(true);
    setVerificationMsg(null);
    try {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      const verified = Boolean(auth.currentUser.emailVerified);
      setEmailVerified(verified);
      if (verified) {
        void ensureUserProfile(auth.currentUser).catch(() => {});
      } else {
        setVerificationMsg('Email is still unverified. Click the link in your inbox, then refresh again.');
      }
    } catch (err) {
      setVerificationMsg(err instanceof Error ? err.message : 'Unable to refresh verification status.');
    } finally {
      setVerificationBusy(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F1A] text-slate-500 text-sm">
        Loading AutoCompany...
      </div>
    );
  }

  if (!signedIn) {
    return <AuthLanding />;
  }

  if (loadingCompanies) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F1A] text-slate-500 text-sm">
        Preparing founder workspace...
      </div>
    );
  }

  if (sessionError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F1A] px-6">
        <div className="max-w-md w-full rounded-lg border border-rose-500/30 bg-white dark:bg-[#101624] p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Session verification issue
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {sessionError}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3.5 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
            >
              Retry session
            </button>
            <button
              type="button"
              onClick={() => void logOut()}
              className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Sign out
            </button>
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
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="p-2 rounded text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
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

      {/* 18-item Navigation */}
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
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400 max-w-[160px] truncate">
                {user.displayName}
              </span>
            )}
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-8 max-w-[1360px] w-full mx-auto">
          {!emailVerified && (
            <div className="mb-6 p-3.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <MailCheck className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  Verify your email address to enable Firestore writes
                </div>
                <p className="text-[11px] opacity-90">
                  Security rules require a verified email claim. {verificationMsg ?? 'Open the verification link sent to your inbox.'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={verificationBusy}
                  onClick={() => void handleSendVerification()}
                  className="px-2.5 py-1.5 rounded border border-amber-600/40 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-amber-50 dark:hover:bg-slate-800 font-medium disabled:opacity-60"
                >
                  Send verification email
                </button>
                <button
                  type="button"
                  disabled={verificationBusy}
                  onClick={() => void handleRefreshVerification()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${verificationBusy ? 'animate-spin' : ''}`} />
                  Refresh status
                </button>
              </div>
            </div>
          )}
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
