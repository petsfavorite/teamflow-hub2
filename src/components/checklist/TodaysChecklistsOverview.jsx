import React, { useMemo } from 'react';
import { Card, CardContent } from "@/components/ui/card";
import { CheckCircle2, Hourglass, Eye } from 'lucide-react';
import { todayStr, getAppTimezone } from '@/lib/timezone';
import moment from 'moment-timezone';

// Mirrors the checklistVisibility backend job: a checklist becomes visible to
// assignees once its visible_date (due_date - visible_day_offset) has arrived
// and, if set, the current time is past visible_time.
// A checklist is closed for the day once its due time has passed today,
// whether it was completed by being full or auto-submitted by the timeout job.
const isPastDue = (dueTime) => {
  if (!dueTime) return false;
  return moment().tz(getAppTimezone()).format('HH:mm') >= dueTime;
};

const isVisibleNow = ({ due_date, visible_time, visible_day_offset }) => {
  if (!due_date) return true;
  const tz = getAppTimezone();
  const visibleDate = moment.tz(due_date, 'YYYY-MM-DD', tz)
    .subtract(visible_day_offset || 0, 'days')
    .format('YYYY-MM-DD');
  const today = todayStr();
  if (visibleDate > today) return false;
  if (visibleDate < today) return true;
  if (!visible_time) return true;
  return moment().tz(tz).format('HH:mm') >= visible_time;
};

const BUCKETS = [
  { key: 'open', label: 'Open now', icon: Eye, tone: 'text-emerald-600', dot: 'bg-emerald-500', desc: 'Visible to assignees, not yet finished' },
  { key: 'later', label: 'Coming open later', icon: Hourglass, tone: 'text-amber-600', dot: 'bg-amber-500', desc: 'Scheduled to become visible later today' },
  { key: 'closed', label: 'Closed for the day', icon: CheckCircle2, tone: 'text-slate-500', dot: 'bg-slate-400', desc: 'Submitted or auto-submitted today' },
];

export default function TodaysChecklistsOverview({ allTemplates, completions, teams, scope, scopeLabel, onOpen }) {
  const today = todayStr();

  const rows = useMemo(() => {
    const byId = new Map(); // template_id -> { template, completion }

    // Today's assigned instances (one-off or spawned by a recurring schedule).
    allTemplates.forEach(t => {
      if (t.due_date !== today) return;
      if (t.status === 'draft' || t.status === 'pending_approval') return;
      byId.set(t.id, { template: t, completion: null });
    });

    // Completions dated today — covers manually submitted lists whose template
    // has since been archived (so it no longer appears in allTemplates).
    completions.forEach(c => {
      if (c.completion_date !== today) return;
      const existing = byId.get(c.checklist_template_id);
      if (existing) {
        // Prefer a finished completion over an in_progress one for status purposes.
        if (!existing.completion || (c.status !== 'in_progress' && existing.completion.status === 'in_progress')) {
          existing.completion = c;
        }
      } else {
        byId.set(c.checklist_template_id, {
          template: {
            id: c.checklist_template_id,
            title: c.checklist_title || 'Checklist',
            due_date: today,
            due_time: '',
            visible_time: '',
            visible_day_offset: 0,
            status: 'archived',
            assigned_to_emails: c.assigned_to_emails || [],
            assigned_to_names: [],
            assigned_teams: [],
            items: c.completed_items || [],
          },
          completion: c,
        });
      }
    });

    const bucketFor = ({ template, completion }) => {
      const finished = completion?.status === 'completed' || completion?.status === 'edited' || template.status === 'closed';
      if (finished) return 'closed';
      if (template.due_date === today && isPastDue(template.due_time)) return 'closed';
      if (!isVisibleNow(template)) return 'later';
      return 'open';
    };

    const inScope = ({ template, completion }) => {
      if (!scope) return true;
      const { teamIds, emails } = scope;
      const teamHit = (template.assigned_teams || []).some(tid => teamIds.includes(tid));
      const emailHit = (template.assigned_to_emails || []).some(e => emails.has(e));
      const compHit = (completion?.assigned_to_emails || []).some(e => emails.has(e));
      return teamHit || emailHit || compHit;
    };

    return [...byId.values()]
      .filter(inScope)
      .map(e => ({ ...e, bucket: bucketFor(e) }));
  }, [allTemplates, completions, today, scope]);

  const grouped = useMemo(() => {
    const g = { open: [], later: [], closed: [] };
    rows.forEach(r => { if (g[r.bucket]) g[r.bucket].push(r); });
    return g;
  }, [rows]);

  const teamName = (id) => teams.find(t => t.id === id)?.name || 'Team';

  const renderCard = ({ template, completion, bucket }) => {
    const items = completion?.completed_items || template.items || [];
    const checked = items.filter(i => i.checked).length;
    const total = items.length;
    const names = template.assigned_to_names?.length
      ? template.assigned_to_names
      : (template.assigned_to_emails || []);
    return (
      <Card
        key={template.id}
        className="border shadow-sm bg-white cursor-pointer hover:shadow-md transition-shadow"
        onClick={() => onOpen?.(template, bucket)}
      >
        <CardContent className="p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <p className="font-medium text-slate-900 text-sm truncate">{template.title}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-[11px] text-slate-500">
                {template.due_time && <span>Due {template.due_time}</span>}
                {template.visible_time && <span className="text-amber-600">Visible {template.visible_time}</span>}
                {completion?.status === 'in_progress' && <span className="text-indigo-600">In progress</span>}
                {completion && (completion.status === 'completed' || completion.status === 'edited') && (
                  <span>By {completion.completed_by_name || completion.completed_by}</span>
                )}
              </div>
              {(names.length > 0 || template.assigned_teams?.length > 0) && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {names.map((n, i) => (
                    <span key={i} className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full truncate max-w-[120px]">{n}</span>
                  ))}
                  {template.assigned_teams?.map(tid => (
                    <span key={tid} className="text-[10px] bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded-full">{teamName(tid)}</span>
                  ))}
                </div>
              )}
            </div>
            {total > 0 && (
              <span className="text-[11px] text-slate-500 shrink-0">{checked}/{total}</span>
            )}
          </div>
        </CardContent>
      </Card>
    );
  };

  if (rows.length === 0) {
    return (
      <div className="mb-2">
        <h2 className="text-lg font-semibold text-slate-900 mb-1">Today's Checklists</h2>
        <p className="text-sm text-slate-500">No checklists {scopeLabel || 'assigned today'}.</p>
      </div>
    );
  }

  return (
    <div className="mb-2">
      <h2 className="text-lg font-semibold text-slate-900 mb-1">Today's Checklists</h2>
      <p className="text-sm text-slate-500 mb-4">Every checklist {scopeLabel || 'assigned today'}, grouped by current status.</p>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {BUCKETS.map(b => {
          const list = grouped[b.key] || [];
          const Icon = b.icon;
          return (
            <div key={b.key} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <div className="flex items-center justify-between mb-1 px-0.5">
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${b.dot}`} />
                  <Icon className={`w-4 h-4 ${b.tone}`} />
                  <h3 className="text-sm font-semibold text-slate-800">{b.label}</h3>
                </div>
                <span className="text-xs font-semibold text-slate-500">{list.length}</span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2 px-0.5">{b.desc}</p>
              <div className="space-y-2">
                {list.length === 0
                  ? <p className="text-xs text-slate-400 px-0.5 py-2">None</p>
                  : list.map(renderCard)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}