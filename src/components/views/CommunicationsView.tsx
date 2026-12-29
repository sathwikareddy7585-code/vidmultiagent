import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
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

  const load = async () => {
    setLoading(true);
    const res = await authFetch(`/api/companies/${company.id}/communications`);
    const json = await res.json();
    if (res.ok) setItems(json.communications ?? []);
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, [company.id, refreshKey]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch(`/api/companies/${company.id}/communications`, {
      method: 'POST',
      body: JSON.stringify({ receiverLabel, messageType, priority, content }),
    });
    if (res.ok) {
      setModalOpen(false);
      setContent('');
      await load();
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
