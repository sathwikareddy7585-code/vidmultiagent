import { useEffect, useState } from 'react';
import { authFetch } from '../../lib/firebase.ts';
import type { ActivityLog, AgentExecution, Company } from '../../types.ts';
import { LoadingRows, PageHeader, StatusText } from '../ui.tsx';

export function ActivityLogsView({ company }: { company: Company }) {
  const [tab, setTab] = useState<'activity' | 'executions'>('activity');
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [executions, setExecutions] = useState<AgentExecution[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      const res = await authFetch(`/api/companies/${company.id}/logs`);
      const json = await res.json();
      if (res.ok) {
        setLogs(json.logs ?? []);
        setExecutions(json.executions ?? []);
      }
      setLoading(false);
    };
    void load();
  }, [company.id]);

  if (loading) return <LoadingRows count={6} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity & Audit Logs"
        description="Immutable audit trail of founder actions, governance decisions, and AI workflow executions."
      />

      <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg">
        <button
          type="button"
          onClick={() => setTab('activity')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            tab === 'activity'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          Company audit log ({logs.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('executions')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            tab === 'executions'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          Agent executions ({executions.length})
        </button>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] overflow-hidden">
        <div className="overflow-x-auto">
          {tab === 'activity' ? (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="px-5 py-3 font-medium">Actor</th>
                  <th className="px-5 py-3 font-medium">Action</th>
                  <th className="px-5 py-3 font-medium">Details</th>
                  <th className="px-5 py-3 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-5 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">{l.actorName}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">{l.action}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-700 dark:text-slate-300">{l.details}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">{l.createdAt.slice(0, 16).replace('T', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="px-5 py-3 font-medium">Agent</th>
                  <th className="px-5 py-3 font-medium">Workflow</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Duration</th>
                  <th className="px-5 py-3 font-medium text-right">Retries</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
                {executions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="px-5 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">{ex.agentName}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">{ex.workflowName}</td>
                    <td className="px-5 py-2.5"><StatusText status={ex.status} /></td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">
                      {ex.durationMs ? `${ex.durationMs}ms` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">
                      {ex.retryCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
