import React, { useEffect, useState } from 'react';
import { FileText, Play, Plus, Send } from 'lucide-react';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { apiJsonRequest, shouldFallbackToFirestoreClient } from '../../lib/apiClient.ts';
import { db } from '../../lib/firebase.ts';
import { createMeeting as fsCreateMeeting, listAgents, stableNumericId, type FsMeeting } from '../../lib/firestore/index.ts';
import type { Agent, Company, Meeting, MeetingMessage } from '../../types.ts';
import {
  EmptyState,
  FieldLabel,
  LoadingRows,
  Modal,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  inputClassName,
} from '../ui.tsx';

export function MeetingsView({ company, refreshKey }: { company: Company; refreshKey: number }) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [activeMeeting, setActiveMeeting] = useState<Meeting | null>(null);
  const [messages, setMessages] = useState<MeetingMessage[]>([]);
  const [founderPrompt, setFounderPrompt] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyRound, setBusyRound] = useState(false);
  const [busySummary, setBusySummary] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [meetingType, setMeetingType] = useState<Meeting['meetingType']>('board');
  const [topic, setTopic] = useState('');
  const [agendaText, setAgendaText] = useState('');
  const [selectedAgentIds, setSelectedAgentIds] = useState<number[]>([]);

  const fsCompanyId = (company as Company & { firestoreId?: string }).firestoreId;

  const loadList = async () => {
    setLoading(true);
    setError(null);
    try {
      if (fsCompanyId) {
        const [mSnap, fsAgents] = await Promise.all([
          getDocs(query(collection(db, 'companies', fsCompanyId, 'meetings'), orderBy('createdAt', 'desc'), limit(25))),
          listAgents(fsCompanyId, 50),
        ]);
        const list: Meeting[] = mSnap.docs.map((d) => {
          const m = d.data() as FsMeeting;
          return {
            id: stableNumericId(m.id),
            companyId: company.id,
            departmentId: null,
            title: m.title,
            meetingType: m.meetingType,
            topic: m.topic || '',
            agenda: m.agenda || [],
            participantAgentIds: [],
            status: m.status === 'active' || m.status === 'completed' ? m.status : 'scheduled',
            summary: m.summary || null,
            minutes: null,
            actionItems: [],
            createdAt: new Date().toISOString(),
          };
        });
        setMeetings(list);
        if (!selectedId && list.length > 0) setSelectedId(list[0].id);
        setAgents(
          fsAgents.map((a) => ({
            id: stableNumericId(a.id),
            companyId: company.id,
            departmentId: null,
            employeeCode: a.employeeCode,
            name: a.name,
            designation: a.designation,
            tier: a.tier,
            managerAgentId: null,
            responsibilities: a.responsibilities || '',
            skills: a.skills || [],
            systemPrompt: a.systemPrompt || '',
            status: a.status === 'inactive' || a.status === 'busy' ? a.status : 'active',
            currentTaskSummary: a.currentTaskSummary || null,
            performanceHistory: [],
          })),
        );
        return;
      }
      const [mRes, aRes] = await Promise.all([
        apiJsonRequest<{ meetings?: Meeting[] }>(`/api/companies/${company.id}/meetings`),
        apiJsonRequest<{ agents?: Agent[] }>(`/api/companies/${company.id}/agents`),
      ]);
      const list = mRes.data.meetings ?? [];
      setMeetings(list);
      if (!selectedId && list.length > 0) setSelectedId(list[0].id);
      setAgents(aRes.data.agents ?? []);
    } catch (err) {
      if (!shouldFallbackToFirestoreClient(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load meetings.');
      }
    } finally {
      setLoading(false);
    }
  };

  const loadRoom = async (meetingId: number) => {
    if (fsCompanyId) {
      const m = meetings.find((x) => x.id === meetingId) ?? null;
      setActiveMeeting(m);
      setMessages([]);
      return;
    }
    try {
      const { data: json } = await apiJsonRequest<{ meeting: Meeting; messages?: MeetingMessage[] }>(
        `/api/companies/${company.id}/meetings/${meetingId}/messages`,
      );
      setActiveMeeting(json.meeting);
      setMessages(json.messages ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load meeting room.');
    }
  };

  useEffect(() => {
    void loadList();
  }, [company.id, fsCompanyId]);

  useEffect(() => {
    if (selectedId) void loadRoom(selectedId);
  }, [selectedId, refreshKey]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (fsCompanyId) {
        const created = await fsCreateMeeting(fsCompanyId, {
          title,
          meetingType,
          topic,
          agenda: agendaText.split('\n').map((s) => s.trim()).filter(Boolean),
        });
        setCreateOpen(false);
        setTitle('');
        setTopic('');
        setAgendaText('');
        setSelectedAgentIds([]);
        await loadList();
        setSelectedId(stableNumericId(created.id));
        return;
      }
      const { data: json } = await apiJsonRequest<{ meeting: Meeting }>(
        `/api/companies/${company.id}/meetings`,
        {
          method: 'POST',
          body: JSON.stringify({
            title,
            meetingType,
            topic,
            agenda: agendaText.split('\n').map((s) => s.trim()).filter(Boolean),
            participantAgentIds: selectedAgentIds,
          }),
        },
      );
      setCreateOpen(false);
      setTitle('');
      setTopic('');
      setAgendaText('');
      setSelectedAgentIds([]);
      await loadList();
      setSelectedId(json.meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to schedule meeting');
    }
  };

  const handleRunRound = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedId) return;
    if (fsCompanyId) {
      setError('Live multi-agent meeting rounds require the full Express + Gemini backend. Meeting agenda records are persisted in Cloud Firestore.');
      return;
    }
    setBusyRound(true);
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/meetings/${selectedId}/run-round`, {
        method: 'POST',
        body: JSON.stringify({ founderPrompt: founderPrompt.trim() || undefined }),
      });
      setFounderPrompt('');
      await loadRoom(selectedId);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run meeting round');
    } finally {
      setBusyRound(false);
    }
  };

  const handleSummarize = async () => {
    if (!selectedId) return;
    if (fsCompanyId) {
      setError('Meeting summarization requires the full Express + Gemini backend.');
      return;
    }
    setBusySummary(true);
    setError(null);
    try {
      await apiJsonRequest(`/api/companies/${company.id}/meetings/${selectedId}/summarize`, {
        method: 'POST',
      });
      await loadRoom(selectedId);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to summarize meeting');
    } finally {
      setBusySummary(false);
    }
  };

  const toggleParticipant = (id: number) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 6 ? [...prev, id] : prev,
    );
  };

  if (loading) return <LoadingRows count={5} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Meeting Room"
        description="Convene board, department, cross-department, or emergency meetings with live multi-agent responses and stored minutes."
        actions={
          <PrimaryButton onClick={() => setCreateOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            New meeting
          </PrimaryButton>
        }
      />

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {meetings.length === 0 ? (
        <EmptyState
          title="No meetings scheduled"
          description="Schedule a board or department meeting so executives can discuss priorities and generate action items."
          action={<PrimaryButton onClick={() => setCreateOpen(true)}>Schedule first meeting</PrimaryButton>}
        />
      ) : (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Meeting List */}
          <div className="lg:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] divide-y divide-slate-200 dark:divide-slate-800/70">
            {meetings.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSelectedId(m.id)}
                className={`w-full text-left px-4 py-3.5 transition-colors ${
                  selectedId === m.id
                    ? 'bg-indigo-500/10'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {m.title}
                  </span>
                  <StatusText status={m.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500 capitalize">
                  {m.meetingType.replace(/_/g, ' ')} · {m.participantAgentIds.length || 3} agents
                </div>
              </button>
            ))}
          </div>

          {/* Active Room */}
          <div className="lg:col-span-8 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#101624] flex flex-col">
            {activeMeeting && (
              <>
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="text-xs text-slate-500 capitalize">
                      {activeMeeting.meetingType.replace(/_/g, ' ')} meeting · <StatusText status={activeMeeting.status} />
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50 mt-0.5">
                      {activeMeeting.title}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">{activeMeeting.topic}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <SecondaryButton
                      onClick={handleSummarize}
                      disabled={busySummary || messages.length === 0 || company.workflowStatus === 'paused'}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {busySummary ? 'Summarizing...' : 'End & summarize'}
                    </SecondaryButton>
                    <PrimaryButton
                      onClick={() => handleRunRound()}
                      disabled={busyRound || company.workflowStatus === 'paused'}
                    >
                      <Play className="w-3.5 h-3.5" />
                      {busyRound ? 'Agents speaking...' : 'Run discussion round'}
                    </PrimaryButton>
                  </div>
                </div>

                {/* Transcript */}
                <div className="p-5 space-y-4 max-h-[440px] overflow-y-auto">
                  {activeMeeting.agenda?.length > 0 && messages.length === 0 && (
                    <div className="text-xs text-slate-500 pb-3 border-b border-slate-200 dark:border-slate-800">
                      <div className="font-medium text-slate-700 dark:text-slate-300 mb-1">Agenda</div>
                      <ul className="list-disc pl-4 space-y-1">
                        {activeMeeting.agenda.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {messages.length === 0 ? (
                    <p className="py-10 text-center text-sm text-slate-500">
                      No messages yet. Click “Run discussion round” or send a founder directive below to start live multi-agent deliberation.
                    </p>
                  ) : (
                    messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`p-3.5 rounded-md border ${
                          msg.senderType === 'founder'
                            ? 'border-indigo-500/40 bg-indigo-500/10'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F1A]'
                        }`}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {msg.senderName}
                            </span>
                            <span className="text-slate-500 ml-2">{msg.senderRole}</span>
                          </div>
                          {msg.stance && (
                            <span className="text-xs text-indigo-600 dark:text-indigo-400 capitalize">
                              {msg.stance}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                          {msg.content}
                        </p>
                      </div>
                    ))
                  )}

                  {activeMeeting.summary && (
                    <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Meeting minutes & decisions (saved to Knowledge Base)
                      </h3>
                      <p className="text-sm text-slate-700 dark:text-slate-300">{activeMeeting.summary}</p>
                      {activeMeeting.actionItems?.length > 0 && (
                        <div className="space-y-1.5 text-xs">
                          <div className="font-medium text-slate-500">Action items</div>
                          {activeMeeting.actionItems.map((ai, i) => (
                            <div key={i} className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-800/60">
                              <span className="text-slate-800 dark:text-slate-200">{ai.item}</span>
                              <span className="text-slate-500 shrink-0">{ai.owner} · {ai.dueDate}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Founder Directive Composer */}
                <form onSubmit={handleRunRound} className="p-4 border-t border-slate-200 dark:border-slate-800 flex gap-2">
                  <input
                    className={inputClassName}
                    placeholder="Add a Founder directive or question and trigger agent responses..."
                    value={founderPrompt}
                    onChange={(e) => setFounderPrompt(e.target.value)}
                    disabled={busyRound || company.workflowStatus === 'paused'}
                  />
                  <PrimaryButton type="submit" disabled={busyRound || !founderPrompt.trim() || company.workflowStatus === 'paused'}>
                    <Send className="w-3.5 h-3.5" />
                    Send & discuss
                  </PrimaryButton>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Schedule AI Meeting" wide>
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel>Meeting title</FieldLabel>
              <input required className={inputClassName} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Q1 Architecture Review" />
            </div>
            <div>
              <FieldLabel>Meeting type</FieldLabel>
              <select className={inputClassName} value={meetingType} onChange={(e) => setMeetingType(e.target.value as Meeting['meetingType'])}>
                <option value="board">Board Meeting</option>
                <option value="department">Department Meeting</option>
                <option value="cross_department">Cross-Department Meeting</option>
                <option value="emergency">Emergency Meeting</option>
              </select>
            </div>
          </div>
          <div>
            <FieldLabel>Topic</FieldLabel>
            <input required className={inputClassName} value={topic} onChange={(e) => setTopic(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Agenda items (one per line)</FieldLabel>
            <textarea rows={3} className={inputClassName} value={agendaText} onChange={(e) => setAgendaText(e.target.value)} />
          </div>
          <div>
            <FieldLabel>Invite agents (select up to 6)</FieldLabel>
            <div className="grid sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded p-2.5">
              {agents.filter((a) => a.status !== 'inactive').slice(0, 20).map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedAgentIds.includes(a.id)}
                    onChange={() => toggleParticipant(a.id)}
                    className="accent-indigo-600"
                  />
                  <span className="truncate text-slate-800 dark:text-slate-200">
                    {a.name} ({a.designation.replace(/ Agent$/, '')})
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <SecondaryButton onClick={() => setCreateOpen(false)}>Cancel</SecondaryButton>
            <PrimaryButton type="submit">Create meeting</PrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
