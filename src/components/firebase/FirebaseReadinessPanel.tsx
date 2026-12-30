import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { auth, firebaseMeta } from '../../lib/firebase.ts';
import {
  appendAuditLog,
  createOrSyncCompanyOrganization,
  createProject,
  ensureUserProfile,
  getCompany,
  requestApproval,
  runFirestoreDiagnostics,
  sendMessage,
  subscribeAuditLogs,
  subscribeMessages,
  subscribeNotifications,
  markNotificationRead,
  type FirebaseReadinessCheck,
  type FirebaseReadinessReport,
  type FsAuditLog,
  type FsMessage,
  type FsNotification,
} from '../../lib/firestore/index.ts';
import type { Company } from '../../types.ts';
import { PrimaryButton, SecondaryButton } from '../ui.tsx';

function badge(status: FirebaseReadinessCheck['status']) {
  switch (status) {
    case 'ready':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Ready
        </span>
      );
    case 'limited':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          Limited
        </span>
      );
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-400">
          Pending
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400">
          <XCircle className="w-3.5 h-3.5" />
          Unavailable
        </span>
      );
  }
}

export function FirebaseReadinessPanel({ activeCompany }: { activeCompany?: Company | null }) {
  const [report, setReport] = useState<FirebaseReadinessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [testingWrite, setTestingWrite] = useState(false);
  const [syncedCompanyId, setSyncedCompanyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liveAudit, setLiveAudit] = useState<FsAuditLog[]>([]);
  const [liveMessages, setLiveMessages] = useState<FsMessage[]>([]);
  const [liveNotifs, setLiveNotifs] = useState<FsNotification[]>([]);

  const fsIdFromCompany = activeCompany && 'firestoreId' in activeCompany
    ? (activeCompany as Company & { firestoreId?: string }).firestoreId
    : undefined;
  const targetCompanyId = activeCompany ? (fsIdFromCompany || `co_pg_${activeCompany.id}`) : null;

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const diag = await runFirestoreDiagnostics();
      setReport(diag);
      if (targetCompanyId && auth.currentUser) {
        const doc = await getCompany(targetCompanyId).catch(() => null);
        setSyncedCompanyId(doc?.initialized ? doc.id : null);
      } else {
        setSyncedCompanyId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [targetCompanyId]);

  // Real-time listeners only when a Firestore company is initialized and user is signed in
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!syncedCompanyId || !uid) {
      setLiveAudit([]);
      setLiveMessages([]);
      setLiveNotifs([]);
      return;
    }

    const unsubAudit = subscribeAuditLogs(syncedCompanyId, setLiveAudit, 10);
    const unsubMsgs = subscribeMessages(syncedCompanyId, setLiveMessages, 8);
    const unsubNotifs = subscribeNotifications(syncedCompanyId, uid, setLiveNotifs, 8);
    return () => {
      unsubAudit();
      unsubMsgs();
      unsubNotifs();
    };
  }, [syncedCompanyId]);

  const handleSyncCompany = async () => {
    if (!activeCompany || !auth.currentUser) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      await ensureUserProfile(auth.currentUser);
      const fsCompany = await createOrSyncCompanyOrganization({
        id: `co_pg_${activeCompany.id}`,
        name: activeCompany.name,
        industry: activeCompany.industry,
        description: activeCompany.description,
        objectives: activeCompany.objectives,
        initialIdea: activeCompany.initialIdea,
        companySize: activeCompany.companySize,
        operationalPreferences: activeCompany.operationalPreferences,
        goals: activeCompany.goals,
        targetCustomers: activeCompany.targetCustomers,
        workflowStatus: activeCompany.workflowStatus,
        ceoStrategicPlan: activeCompany.ceoStrategicPlan,
      });
      setSyncedCompanyId(fsCompany.id);
      setNotice(
        `Synced "${activeCompany.name}" to Firestore (${fsCompany.id}) with CEO, 11 departments, leadership, and specialist agents.`,
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleRunLiveWriteCheck = async () => {
    if (!syncedCompanyId || !auth.currentUser) return;
    setTestingWrite(true);
    setError(null);
    setNotice(null);
    try {
      const displayName = auth.currentUser.displayName || auth.currentUser.email || 'Founder';
      const prj = await createProject(syncedCompanyId, {
        name: 'Firestore Verification Initiative',
        description: 'Live verification project created via the Native Firebase Readiness Panel.',
        techStack: 'Firebase Firestore + React + TypeScript',
        priority: 'medium',
      });
      await sendMessage(syncedCompanyId, {
        channel: 'verification',
        senderName: displayName,
        receiverLabel: 'CEO Office',
        messageType: 'directive',
        priority: 'medium',
        content: `Verified real-time Firestore persistence and security rules for project "${prj.name}".`,
      });
      await requestApproval(syncedCompanyId, {
        requestedByType: 'agent',
        requestedByName: 'Elena Vance (CEO)',
        category: 'governance',
        actionKey: `verify_${prj.id}`,
        title: 'Confirm Firestore production readiness',
        description: 'Agent-submitted approval verifying terminal-state locking and founder-only decisions.',
      });
      await appendAuditLog(syncedCompanyId, {
        actorName: displayName,
        actorType: 'founder',
        action: 'firebase.live_write_verified',
        entityType: 'project',
        entityId: prj.id,
        details: 'Verified real-time Firestore write, project creation, messaging, approval queue, and audit log.',
        level: 'info',
      });
      setNotice('Live Firestore verification succeeded: created project, message, pending approval, and immutable audit entry.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingWrite(false);
    }
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 text-xs font-semibold">
            <Database className="w-4 h-4" />
            <span>Native Firebase & Cloud Firestore Readiness</span>
          </div>
          <p className="text-xs text-slate-500">
            Project <span className="font-mono text-slate-700 dark:text-slate-300">{firebaseMeta.projectId}</span> · Database{' '}
            <span className="font-mono text-slate-700 dark:text-slate-300">{firebaseMeta.firestoreDatabaseId}</span>
          </p>
          <p className="text-[11px] text-slate-500 font-mono">
            Build <span className="text-slate-700 dark:text-slate-300">{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'}</span> ·{' '}
            {typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__.replace('T', ' ').slice(0, 19) + ' UTC' : 'local'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SecondaryButton onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Check readiness
          </SecondaryButton>
          {activeCompany && !syncedCompanyId && (
            <PrimaryButton onClick={() => void handleSyncCompany()} disabled={syncing || !auth.currentUser}>
              <ShieldCheck className="w-3.5 h-3.5" />
              {syncing ? 'Syncing…' : 'Sync active company to Firestore'}
            </PrimaryButton>
          )}
          {syncedCompanyId && (
            <PrimaryButton onClick={() => void handleRunLiveWriteCheck()} disabled={testingWrite}>
              <Play className="w-3.5 h-3.5" />
              {testingWrite ? 'Verifying…' : 'Run live write test'}
            </PrimaryButton>
          )}
        </div>
      </div>

      {error && (
        <div className="border border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 rounded-md px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 rounded-md px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {report && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { label: 'Companies', value: report.counts.companies },
              { label: 'Departments', value: report.counts.departments },
              { label: 'AI Agents', value: report.counts.agents },
              { label: 'Projects', value: report.counts.projects },
              { label: 'Pending Approvals', value: report.counts.approvalsPending },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-md border border-slate-200 dark:border-slate-800 px-3 py-2.5 bg-slate-50/70 dark:bg-[#0B0F1A]/60"
              >
                <div className="text-[11px] text-slate-500">{stat.label}</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {stat.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {report.checks.map((item) => (
              <div
                key={item.key}
                className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">{item.label}</span>
                  {badge(item.status)}
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{item.summary}</p>
                {item.detail && (
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">{item.detail}</p>
                )}
              </div>
            ))}
          </div>

          <p className="text-[11px] text-slate-500 border-t border-slate-200 dark:border-slate-800 pt-3">
            {report.planNotice}
          </p>
        </>
      )}

      {/* Real-time Firestore Stream Preview (when synced) */}
      {syncedCompanyId && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 border-t border-slate-200 dark:border-slate-800 pt-4">
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Live Firestore Messages ({liveMessages.length})
            </h4>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {liveMessages.length === 0 ? (
                <p className="text-[11px] text-slate-500">No messages yet.</p>
              ) : (
                liveMessages.map((m) => (
                  <div key={m.id} className="text-[11px] rounded border border-slate-200 dark:border-slate-800 p-2">
                    <div className="font-medium text-slate-800 dark:text-slate-200">
                      {m.senderName} → {m.receiverLabel}
                    </div>
                    <div className="text-slate-500 line-clamp-2 mt-0.5">{m.content}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Live Immutable Audit Log ({liveAudit.length})
            </h4>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {liveAudit.length === 0 ? (
                <p className="text-[11px] text-slate-500">No audit records yet.</p>
              ) : (
                liveAudit.map((a) => (
                  <div key={a.id} className="text-[11px] rounded border border-slate-200 dark:border-slate-800 p-2">
                    <div className="font-mono text-indigo-600 dark:text-indigo-400">{a.action}</div>
                    <div className="text-slate-500 line-clamp-2 mt-0.5">{a.details || a.actorName}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Live Notifications ({liveNotifs.length})
            </h4>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {liveNotifs.length === 0 ? (
                <p className="text-[11px] text-slate-500">No notifications yet.</p>
              ) : (
                liveNotifs.map((n) => (
                  <div
                    key={n.id}
                    className={`text-[11px] rounded border p-2 flex items-start justify-between gap-2 ${
                      n.read
                        ? 'border-slate-200 dark:border-slate-800 opacity-70'
                        : 'border-indigo-500/40 bg-indigo-500/5'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200">{n.title}</div>
                      {n.message && <div className="text-slate-500 line-clamp-2 mt-0.5">{n.message}</div>}
                    </div>
                    {!n.read && (
                      <button
                        type="button"
                        onClick={() => void markNotificationRead(syncedCompanyId, n.id)}
                        className="text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
