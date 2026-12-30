import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { collection, getDocs, limit, orderBy, query as fsQuery } from 'firebase/firestore';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { db } from '../../lib/firebase.ts';
import { sendMessage as fsSendMessage, stableNumericId, type FsMessage } from '../../lib/firestore/index.ts';
import type { Communication, Company } from '../../types.ts';
import {
  FieldLabel,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

export function CommunicationsView({ company, refreshKey }: { company: Company; refreshKey: number }) {
  const [items, setItems] = useState<Communication[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [receiverLabel, setReceiverLabel] = useState('Elena Vance (CEO)');
  const [messageType, setMessageType] = useState('task_assignment');
  const [priority, setPriority] = useState('medium');
  const [content, setContent] = useState('');

  const [error, setError] = useState<string | null>(null);
  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      if (fsCompanyId) {
        const snap = await getDocs(
          fsQuery(collection(db, 'companies', fsCompanyId, 'messages'), orderBy('createdAt', 'desc'), limit(50)),
        );
        setItems(
          snap.docs.map((d) => {
            const m = d.data() as FsMessage;
            return {
              id: stableNumericId(m.id),
              companyId: company.id,
              senderAgentId: null,
              senderName: m.senderName,
              receiverLabel: m.receiverLabel,
              messageType: m.messageType,
              priority: m.priority,
              content: m.content,
              responseStatus: 'completed',
              hopCount: 1,
              createdAt: new Date().toISOString(),
            };
          }),
        );
        return;
      }
      const { data: json } = await apiJsonRequest<{ communications?: Communication[] }>(
        `/api/companies/${company.id}/communications`,
      );
      setItems(json.communications ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load communications.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [company.id, fsCompanyId, refreshKey]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (fsCompanyId) {
        await fsSendMessage(fsCompanyId, {
          channel: 'executive',
          senderName: 'Founder',
          receiverLabel,
          messageType: messageType === 'escalation' ? 'directive' : 'directive',
          priority: priority as FsMessage['priority'],
          content,
        });
        setModalOpen(false);
        setContent('');
        await load();
        return;
      }
      await apiJsonRequest(`/api/companies/${company.id}/communications`, {
        method: 'POST',
        body: JSON.stringify({ receiverLabel, messageType, priority, content }),
      });
      setModalOpen(false);
      setContent('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send message.');
    }
  };

  if (loading) return <LoadingRows count={5} />;

  const filtered = items.filter((m) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      m.senderName.toLowerCase().includes(q) ||
      m.receiverLabel.toLowerCase().includes(q) ||
      m.content.toLowerCase().includes(q) ||
      m.messageType.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Communication Center"
        description="Structured interdepartmental messaging log with loop protection and priority tracking."
        actions={
          <PrimaryButton onClick={() => setModalOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            Send message
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          className={`${inputClassName} pl-9`}
          placeholder="Search messages, agents, or types..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800/70">
        {filtered.length === 0 ? (
          <p className="py-12 text-center text-sm text-slate-500">No messages match your search.</p>
        ) : (
          filtered.map((m) => (
            <div key={m.id} className="px-5 py-4 space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                <div className="text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{m.senderName}</span>
                  <span className="mx-1.5">→</span>
                  <span className="font-medium text-slate-800 dark:text-slate-200">{m.receiverLabel}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-500">
                  <span className="capitalize">{m.messageType.replace(/_/g, ' ')}</span>
                  <span>·</span>
                  <span className="capitalize">{m.priority}</span>
                  <span>·</span>
                  <StatusText status={m.responseStatus} />
                </div>
              </div>
              <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">{m.content}</p>
            </div>
          ))
        )}
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Send Internal Message">
        <form onSubmit={handleSend} className="space-y-4">
          <div>
            <FieldLabel>Recipient (agent or department)</FieldLabel>
            <input required className={inputClassName} value={receiverLabel} onChange={(e) => setReceiverLabel(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel>Message type</FieldLabel>
              <select className={inputClassName} value={messageType} onChange={(e) => setMessageType(e.target.value)}>
                <option value="task_assignment">Task Assignment</option>
                <option value="approval_request">Approval Request</option>
                <option value="progress_update">Progress Update</option>
                <option value="cross_department_request">Cross-Department Request</option>
                <option value="issue_report">Issue Report</option>
                <option value="escalation">Escalation</option>
              </select>
            </div>
            <div>
              <FieldLabel>Priority</FieldLabel>
              <select className={inputClassName} value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
          </div>
          <div>
            <FieldLabel>Message</FieldLabel>
            <textarea required rows={4} className={inputClassName} value={content} onChange={(e) => setContent(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setModalOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Send</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
