import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, Pause, Play, Sparkles, X } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { Company, OverviewData, ViewKey } from '../../types.ts';
import {
  LoadingRows,
  MetricBlock,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
} from '../ui.tsx';

export function OverviewView({
  company,
  onCompanyChange,
  onNavigate,
  refreshKey,
}: {
  company: Company;
  onCompanyChange: (c: Company) => void;
  onNavigate: (v: ViewKey) => void;
  refreshKey: number;
}) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyCeo, setBusyCeo] = useState(false);
  const [busyToggle, setBusyToggle] = useState(false);
  const [ceoMessage, setCeoMessage] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/overview`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load overview');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, refreshKey]);

  const handleRunCeoPlan = async () => {
    setBusyCeo(true);
    setCeoMessage(null);
    setError(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/ceo/bootstrap`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'CEO planning failed');
      onCompanyChange(json.company);
      setCeoMessage('CEO generated a fresh strategic plan, updated department KPIs, and queued a governance approval.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CEO workflow error');
    } finally {
      setBusyCeo(false);
    }
  };

  const handleToggleWorkflow = async () => {
    setBusyToggle(true);
    setError(null);
    try {
      const next = company.workflowStatus === 'active' ? 'paused' : 'active';
      const res = await authFetch(`/api/companies/${company.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ workflowStatus: next }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update status');
      onCompanyChange(json.company);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update workflow state');
    } finally {
      setBusyToggle(false);
    }
  };

  const handleApproval = async (id: number, status: 'approved' | 'rejected') => {
    setError(null);
    try {
      const res = await authFetch(`/api/companies/${company.id}/approvals/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Decision failed');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval update failed');
    }
  };

  if (loading && !data) return <LoadingRows count={6} />;

  return (
    <div className="space-y-8">
      <PageHeader
        title={company.name}
        description={`${company.industry} · Workflows ${company.workflowStatus === 'active' ? 'active' : 'paused by Founder'} · ${company.companySize}`}
        actions={
          <>
            <SecondaryButton onClick={handleToggleWorkflow} disabled={busyToggle}>
              {company.workflowStatus === 'active' ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pause workflows</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume workflows</span>
                </>
              )}
            </SecondaryButton>
            <PrimaryButton onClick={handleRunCeoPlan} disabled={busyCeo || company.workflowStatus === 'paused'}>
              <Sparkles className="w-3.5 h-3.5" />
              <span>{busyCeo ? 'CEO planning...' : 'Run CEO strategic plan'}</span>
            </PrimaryButton>
          </>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {ceoMessage && (
        <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-sm text-emerald-700 dark:text-emerald-300">
          {ceoMessage}
        </div>
      )}

      {data && (
        <>
          {/* Primary Metric Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
            <MetricBlock label="AI employees" value={data.metrics.totalAgents} context={`${data.metrics.activeAgents} active`} />
            <MetricBlock label="Departments" value={data.metrics.departments} context="Core + recommended" />
            <MetricBlock label="Active projects" value={data.metrics.activeProjects} context="Portfolio tracked" />
            <MetricBlock label="Open tasks" value={data.metrics.pendingTasks} context={`${data.metrics.completedTasks} completed`} />
            <MetricBlock label="Meetings" value={data.metrics.activeMeetings} context="Scheduled or live" />
            <MetricBlock
              label="Sales pipeline"
              value={`$${Math.round(data.metrics.totalPipelineValue / 1000)}k`}
              context={company.isDemoSeeded ? 'Includes demo leads' : 'Stored CRM'}
            />
          </div>

          {/* Analytics Row */}
          <div className="grid lg:grid-cols-12 gap-6 items-stretch">
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 flex flex-col">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Department staffing & task load
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Live counts from PostgreSQL across departments
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('departments')}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                >
                  View departments
                </button>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.deptPerformance.slice(0, 8)} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" vertical={false} />
                    <XAxis dataKey="code" tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#1e293b',
                        borderRadius: '6px',
                        color: '#f8fafc',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="agentCount" name="AI Agents" fill="#6366f1" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="totalTasks" name="Tasks" fill="#334155" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 flex flex-col">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Sales pipeline by stage
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Demo/stored CRM value distribution
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('sales')}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                >
                  Open CRM
                </button>
              </div>
              <div className="h-64 w-full">
                {data.pipelineByStage.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-500">
                    No pipeline records yet.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.pipelineByStage} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" horizontal={false} />
                      <XAxis type="number" tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} />
                      <YAxis
                        type="category"
                        dataKey="stage"
                        width={88}
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        tickFormatter={(s: string) => s.replace(/_/g, ' ')}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(val: unknown) => [`$${Number(val ?? 0).toLocaleString()}`, 'Value']}
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#1e293b',
                          borderRadius: '6px',
                          color: '#f8fafc',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="value" fill="#818cf8" radius={[0, 3, 3, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Pending Approvals & CEO Announcements */}
          <div className="grid lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Founder approval queue
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {data.metrics.pendingApprovals} pending
                </span>
              </div>

              {data.pendingApprovalsList.length === 0 ? (
                <p className="py-8 text-sm text-slate-500 text-center">
                  All governance approvals are resolved.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800/70">
                  {data.pendingApprovalsList.map((item) => (
                    <div key={item.id} className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {item.title}
                        </div>
                        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          {item.requestedByName} · {item.category.replace(/_/g, ' ')}
                          {item.estimatedAmount && Number(item.estimatedAmount) > 0
                            ? ` · $${Number(item.estimatedAmount).toLocaleString()} (proposed)`
                            : ''}
                        </div>
                        <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {item.description}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleApproval(item.id, 'approved')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-colors"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproval(item.id, 'rejected')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  CEO announcements
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('company')}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Charter & plan
                </button>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800/70">
                {(company.ceoAnnouncements ?? []).slice(0, 4).map((ann) => (
                  <div key={ann.id} className="py-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {ann.title}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                        {ann.date}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {ann.message}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Recent Activity */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Recent company activity
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('logs')}
                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Full audit log
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-2.5 font-medium">Actor</th>
                    <th className="px-5 py-2.5 font-medium">Action</th>
                    <th className="px-5 py-2.5 font-medium">Details</th>
                    <th className="px-5 py-2.5 font-medium">Level</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60">
                  {data.recentActivities.slice(0, 8).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <td className="px-5 py-2.5 text-slate-900 dark:text-slate-100 whitespace-nowrap font-medium">
                        {log.actorName}
                      </td>
                      <td className="px-5 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="px-5 py-2.5 text-slate-600 dark:text-slate-300 max-w-md truncate">
                        {log.details}
                      </td>
                      <td className="px-5 py-2.5">
                        <StatusText status={log.level === 'warning' ? 'pending' : log.level === 'error' ? 'failed' : 'active'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
